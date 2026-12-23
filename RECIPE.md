# claude-resume

After a reboot, Herdr brings every terminal back as a plain shell. With this mod, the tabs that were running Claude Code start it again on their own, in the same conversation, and a notification names the tabs it resumed. The mod itself shows nothing in the window.

![claude-resume](preview.png)

## What you see

- Nothing in the layout: the mod is an empty floating block of size 0×0.
- After a reboot or a herdr-core restart, each tab that was running Claude Code gets `cd -- '<folder>' && claude --resume <session id>` typed into its shell, a few seconds after the window opens.
- One notification per look, titled "Resuming Claude sessions", with the resumed tabs' titles (or addresses) separated by commas.

## How it behaves

- Agent statuses are not used or drawn. There are no clicks, keys or hovers.
- First look 3 seconds after the mod starts, then every 30 seconds. While a recovered terminal is waiting to be resumed, the next look comes after 5 seconds.
- For each live local terminal whose foreground program is Claude Code, it stores three labels on the terminal: `claude.session` (session id), `claude.cwd` (the session's folder) and `claude.shell` (the terminal's first process as `<pid>@<start time>`). Labels are written only when a value changed.
- For a terminal that has `claude.session` and whose foreground is its own shell:
  - same shell as `claude.shell`: the person left Claude; all three labels are removed and nothing is resumed.
  - a different shell: the terminal was recovered. The first look only remembers it; the next one sets `claude.shell` to the new shell and then sends the resume command.
- A terminal with the labels but some other program in the foreground is left alone.
- At most 4 terminals are resumed per look; the rest follow in the next looks.

## Built from

- `mods/claude-resume/mod.json`: `{ "place": "none" }`.
- `mods/claude-resume/main.js`: one `View` whose `render` returns an empty `div()`.
- Placed by the layout as a floating block on the root node: `{ "id": "claude-resume", "content": { "mod": "claude-resume" }, "edge": "bottom", "align": "end" }`. No props.
- From `herdr`: `hc`, `exec`, `readTextFile`, `home`, `notify`, `checking`. Timers: `cx.timer.after`, `cx.timer.every`; work runs in `cx.spawn`.
- Programs it runs:
  - `hc ls --json`, then `hc get <address> --json` for each live terminal (`pid`, `foreground`, `labels`, `title`);
  - `env LC_ALL=C ps -o pid=,lstart= -p <pids>` for start times;
  - `hc label <address> k=v…` (`k=` removes a label);
  - `hc send <address> <command>`.
- Files it reads: `~/.claude/sessions/<foreground pid>.json`, Claude Code's own record of a running session (`pid`, `sessionId`, `cwd`).

## Watch out

- Herdr's shipped layouts are replaced on every start, so the floating block must go into a cloned or personal layout, not into `main`.
- After a reboot, pids repeat. Compare the shell by pid and start time, not pid alone, and run `ps` with `LC_ALL=C` so the start time reads the same on every start.
- Set `claude.shell` to the new shell before sending the command. Otherwise an app restart between the two could resume the same terminal twice.
- Claude Code's foreground `name` is its version number; recognise it by `argv[0]` ending in `claude`.
- Take the session id only when it is a UUID and the file's `pid` matches the foreground pid; single-quote the folder in the command.
- `init` runs during `herdr-app check`: return before starting timers when `checking()` is true.
- `hc ls --json` is a short listing; labels, pid and foreground come from `hc get`.
- Skip terminals whose address contains `/` (other machines).
- Assumes macOS or Linux, a POSIX shell in the terminal and `claude` on its PATH. Windows is not handled.

## Done when

- `herdr-app check mods/claude-resume` passes and `herdr-app status` shows the float with no errors.
- Within 30 seconds of Claude Code running in a tab, `hc get <address> --json` shows the three `claude.*` labels.
- A terminal with an idle shell, a valid `claude.session` and a `claude.shell` that is not its shell gets the resume command within about 10 seconds, once.
- After leaving Claude with `/exit`, the labels are gone within 30 seconds.
