# claude-resume

After a reboot, Herdr brings every terminal back as a plain shell. With this mod, the tabs that were running Claude Code start it again on their own, in the same conversation. While they do, a dialog over the dimmed window lists those tabs with a progress bar; it closes by itself and a notification says how many sessions are back. The rest of the time the mod shows nothing.

![claude-resume](preview.png)

## What you see

- Nothing in the layout: the mod is an empty floating block of size 0×0.
- After a reboot or a herdr-core restart, each tab that was running Claude Code gets the resume command typed into its shell, within a few seconds of the window opening:
  - POSIX shell: `cd -- '<folder>' && claude --resume <session id>`;
  - PowerShell (`powershell.exe`, `pwsh`): `Set-Location -LiteralPath '<folder>'; if ($?) { claude --resume <session id> }`.
- While that happens, a dialog in the middle of the dimmed window, 440 px wide, as tall as its content, on the theme's `popover` color with 18 px padding and 12 px between its parts, top to bottom:
  - a title in 15 px semibold, "Resuming Claude sessions", and on the right in 12 px `muted` the count "2 of 5" (tabs that are ready or did not start, of all). When all are settled the title reads "Claude sessions are back";
  - one paragraph in `muted`: "Your terminals came back after a reboot or a Herdr restart. Claude is starting again in the tabs where it was running.";
  - a progress bar 6 px high with 3 px corners: `raised` track, `accent` fill. A waiting tab counts 0, a starting one a half, a ready or failed one 1; the fill is never under 4% and slides to its new width in 250 ms;
  - one row per tab, at most 8, then "and N more" in 12 px `dim`. A row is a mark 14 px wide, the tab's title (or its `where` label, or its address), and its state in 12 px on the right;
  - a last line in 11 px `dim`: "Esc hides this. The tabs keep loading."
- When everything is settled, one notification: "3 Claude sessions are back" ("Claude session is back" for one) with the tabs' names, level success; or "Some Claude sessions did not come back" with the names of those tabs, level warning.

## How it behaves

- Agent statuses are not used or drawn. Each tab in the dialog has one of four states:
  - waiting: `○` in `dim`, name in `muted`, "waiting";
  - starting (the command was sent): a braille spinner in `working`, "starting";
  - ready (Claude Code is the tab's foreground program): `✓` in `done`, "ready";
  - failed (no Claude after 20 seconds, the command could not be sent, or the labels went): `✕` and "did not start" in `blocked`.
- The dialog takes the keyboard and swallows every key, so nothing is typed into the shells; Esc closes it. A click beside it does not close it. Hidden with Esc, it is not opened again for the same recovery.
- The dialog shows the finished state for one more look (about a second), then closes. It also closes itself within a second when there is nothing to show, and after 35 seconds whatever happens.
- First look 0.3 seconds after the mod starts. For the first 20 seconds it looks every 2 seconds (herdr-core may still be bringing terminals back), then every 30 seconds. While any tab is waiting or starting, the next look comes after 1 second.
- For each live local terminal whose foreground program is Claude Code, it stores three labels on the terminal: `claude.session` (session id), `claude.cwd` (the session's folder) and `claude.shell` (the terminal's first process as `<pid>@<start time>`). Labels are written only when a value changed.
- For a terminal that has `claude.session` and whose foreground is its own shell:
  - same shell as `claude.shell`: the person left Claude; all three labels are removed and nothing is resumed.
  - a different shell: the terminal was recovered. It is listed in the dialog at once. As soon as the shell is 1 second old (3 seconds for PowerShell), the mod sets `claude.shell` to the new shell and sends the resume command.
  - the same shell just after the command was sent: left alone until Claude shows up or the 20 seconds pass; after that the labels are removed.
- A terminal with the labels but some other program in the foreground is left alone.
- A terminal whose own program is Claude Code (foreground pid equals the terminal pid, as with `hc run claude …`) is neither labelled nor typed into.
- At most 4 terminals are resumed per look; the rest follow in the next looks. The commands of one look are sent side by side.

## Built from

- `mods/claude-resume/mod.json`: `{ "place": "none" }`.
- `mods/claude-resume/main.js`: one `View` with two roles. In the layout it runs the looks and `render` returns an empty `div()`. Opened as an overlay it only draws the dialog.
- The dialog: `openOverlay({ mod: "claude-resume", props: { role: "progress" }, kind: "dialog", modal: true, width: 440 })`, closed with `closeOverlay`. What it shows travels through shared state: the layout copy calls `setShared("claude-resume.progress", { items: [{ name, state }] })` when something changed and sets it to `null` at the end; the dialog reads it with `shared()` in `render`.
- Placed by the layout as a floating block on the root node: `{ "id": "claude-resume", "content": { "mod": "claude-resume" }, "edge": "bottom", "align": "end" }`. No props.
- From `herdr`: `hc`, `exec`, `readTextFile`, `home`, `notify`, `checking`, `openOverlay`, `closeOverlay`, `props`, `shared`, `setShared`, `theme`, and `window().platform` to tell Windows apart. From `gpui-base`: `v_flex`, `h_flex`. Timers: `cx.timer.after`, `cx.timer.every`; work runs in `cx.spawn`. The dialog uses `cx.focus_handle()`, `track_focus`, `on_key_down`, `.frames()` for the spinner and `.transition("width", 250)` on the bar.
- Programs it runs:
  - `hc ls --json`, then `hc get <address> --json` for each live terminal (`pid`, `foreground`, `labels`, `title`);
  - start times and ages: `env LC_ALL=C ps -o pid=,etime=,lstart= -p <pids>` on macOS and Linux (`etime` is the age, `[[dd-]hh:]mm:ss`); on Windows the age is worked out from the start time, and the command is `powershell.exe -NoProfile -NonInteractive -Command "Get-Process -Id <pids> -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1}' -f $_.Id, $_.StartTime.ToUniversalTime().ToString('o') }"`;
  - `hc label <address> k=v…` (`k=` removes a label);
  - `hc send <address> <command>`.
- Files it reads: `~/.claude/sessions/<foreground pid>.json`, Claude Code's own record of a running session (`pid`, `sessionId`, `cwd`).

## Watch out

- Herdr's shipped layouts are replaced on every start, so the floating block must go into a cloned or personal layout, not into `main`.
- After a reboot, pids repeat. Compare the shell by pid and start time, not pid alone, and run `ps` with `LC_ALL=C` so the start time reads the same on every start.
- Set `claude.shell` to the new shell before sending the command. Otherwise an app restart between the two could resume the same terminal twice.
- Right after the command is sent the shell is still the foreground program for a moment. Without remembering that the tab is starting, the next look, a second later, would take it for a tab the person left and remove its labels.
- An overlay copy of the mod must never run the looks, or two copies resume the same tabs. Tell the copies apart with `props()` from `herdr` (`role`, `overlay`), not with the first argument of `init`: for an overlay that argument did not carry the props, the copy took itself for the layout one, and the dialog came up empty and 0 px high.
- `hc send` waits until the shell is quiet: about 0.2 seconds into an idle shell, 1 to 2 seconds into one that has just started, longer after a program has just exited. Send the commands of one look together and wait for all of them, not one after another.
- Open the dialog before sending, and let it take the keyboard, so that nobody starts a line in a shell that is about to be typed into.
- Shared state is saved to disk. Set it to `null` when the recovery is over and when the layout copy starts, so a dialog left from before a reload closes itself.
- Notifications are overlays too: `herdr-app status` lists `toast` under `overlays` while one shows.
- `herdr-app check` only loads the layout role. Try the dialog in the app: `herdr-app shot` shows it.
- Claude Code's foreground `name` is its version number; recognise it by `argv[0]` ending in `claude`.
- Take the session id only when it is a UUID and the file's `pid` matches the foreground pid; single-quote the folder in the command.
- `init` runs during `herdr-app check`: return before starting timers when `checking()` is true.
- `hc ls --json` is a short listing; labels, pid and foreground come from `hc get`.
- Skip terminals whose address contains `/` (other machines).
- Needs `claude` on the shell's PATH. macOS and Linux: a POSIX shell. Windows: PowerShell; a `cmd.exe` tab gets the POSIX command, which fails there and starts nothing.
- Recognises Claude Code's native binary only. An npm install shows `node` as the foreground program and is not recognised.
- Windows:
  - `argv[0]` is a full path such as `C:\Users\<you>\.local\bin\claude.exe`, and the case varies (`claude.EXE` happens). Compare the last path part, without `.exe`, case-insensitively.
  - An idle PowerShell has the terminal's own pid as its foreground pid, as on macOS.
  - Windows PowerShell 5.1 has no `&&`: use `if ($?) { … }` after `Set-Location`, so a missing folder stops the command.
  - PowerShell treats the curly quotes `‘ ’ ‚ ‛` as single quotes too: double each of them, not only `'`.
  - Format start times with `ToUniversalTime().ToString('o')`, which reads the same whatever the system language.
  - Build the session file path with `\`.
  - `herdr-app` is a window app: its CLI prints nothing in a console. Run it with `Start-Process … -NoNewWindow -Wait -RedirectStandardOutput <file>`.

## Done when

- `herdr-app check mods/claude-resume` passes and `herdr-app status` shows the float with no errors.
- Within 30 seconds of Claude Code running in a tab, `hc get <address> --json` shows the three `claude.*` labels.
- A terminal with an idle shell, a valid `claude.session` and a `claude.shell` that is not its shell gets the resume command within about 3 seconds while the mod is in its first 20 seconds (within 30 seconds later), once. The dialog lists it, shows it as ready once Claude is its foreground program, and closes about a second later; `herdr-app status` then shows no `claude-resume` overlay.
- Six such terminals at once all get the command within a few seconds, four per look.
- A terminal whose folder does not exist is marked "did not start" after 20 seconds, its labels are removed and the warning notification names it.
- After leaving Claude with `/exit`, the labels are gone within 30 seconds.
- The same holds on Windows in a PowerShell tab, where `claude.shell` reads like `4960@2026-12-23T11:14:12.7622437Z`.
