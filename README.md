# claude-resume

A [Herdr](https://herdr.dev) mod that brings Claude Code sessions back after a reboot.

Herdr restores your spaces, tabs and terminals after a reboot, but each terminal comes back as a plain shell: the Claude Code session that was running in it is gone until you type `claude --resume` yourself. This mod does that for you.

![claude-resume](preview.png)

*Illustration: the mod itself draws nothing.*

## How it works

- While Claude Code runs in a tab, the mod notes its session id on the terminal as labels (`claude.session`, `claude.cwd`, `claude.shell`). herdr-core stores labels with the terminal, so they survive a reboot.
- When a labelled terminal comes back as a fresh shell, the mod types `claude --resume <id>` into it, in the session's folder, and shows a notification:
  - POSIX shell (macOS, Linux): `cd -- '<folder>' && claude --resume <id>`
  - PowerShell (Windows): `Set-Location -LiteralPath '<folder>'; if ($?) { claude --resume <id> }`
- If you leave Claude yourself (`/exit`), the shell is still the same one, so the mod drops the labels and resumes nothing.

It looks every 30 seconds, and every 5 seconds while a recovered terminal is waiting. It resumes at most 4 terminals per look.

## Install

1. Copy `mods/claude-resume/` to `~/.config/herdr-app/mods/claude-resume/`.
2. The mod draws nothing, so it has to be placed in your layout by hand. Herdr's own layouts are replaced on every start, so clone the one you use first:

   ```sh
   herdr-app do layout.clone '{"name":"main","as":"herdr-claude"}'
   ```

3. In `~/.config/herdr-app/layouts/herdr-claude.json`, add this to the root node:

   ```json
   "floating": [
     { "id": "claude-resume", "content": { "mod": "claude-resume" }, "edge": "bottom", "align": "end" }
   ]
   ```

4. Check it: `herdr-app check ~/.config/herdr-app/mods/claude-resume`

Or point your agent at this repo and ask it to add the mod; `RECIPE.md` is the brief.

### Windows (PowerShell)

The same mod, the same steps; only the commands look different. `herdr-app` is a window app on Windows, so it prints nothing in a console: run it through `Start-Process` and read its output from a file. Windows PowerShell 5.1 also drops the inner quotes of a JSON argument unless they are escaped.

```powershell
Copy-Item -Recurse .\mods\claude-resume "$HOME\.config\herdr-app\mods\"

Start-Process herdr-app -ArgumentList 'do', 'layout.clone', '"{\"name\":\"main\",\"as\":\"herdr-claude\"}"' `
  -NoNewWindow -Wait -RedirectStandardOutput "$env:TEMP\herdr-out.txt"; Get-Content "$env:TEMP\herdr-out.txt"

# step 3: add the "floating" entry to $HOME\.config\herdr-app\layouts\herdr-claude.json

Start-Process herdr-app -ArgumentList 'check', "`"$HOME\.config\herdr-app\mods\claude-resume`"" `
  -NoNewWindow -Wait -RedirectStandardOutput "$env:TEMP\herdr-out.txt"; Get-Content "$env:TEMP\herdr-out.txt"
```

## What it touches

The mod runs `hc` (list terminals, read and set labels, send the resume command) and, for process start times, `ps` on macOS and Linux or `powershell.exe` with `Get-Process` on Windows. It reads `~/.claude/sessions/<pid>.json`. It does not use the network and does not change Claude Code's settings.

## Limits

- It lives in the Herdr window: sessions are noted and resumed only while the app is open.
- A session that ran for less than about 30 seconds before the reboot may not have been noted.
- Platforms:
  - Windows 11 with Windows PowerShell 5.1: tested. Noting a session, forgetting it after `/exit` and resuming a recovered terminal were checked with this version; an earlier version of the same logic resumed 9 sessions after a real reboot.
  - macOS: in progress. Noting a session, forgetting it after `/exit` and resuming a simulated recovered terminal work; a real reboot has not been tested yet.
  - Linux: written for it, not tested yet.
- On Windows the terminal's shell must be PowerShell (`powershell.exe` or `pwsh`). A `cmd.exe` tab gets the POSIX command, which fails there and starts nothing.
- Claude Code is recognised by its native binary (`claude`, `claude.exe`), as the native installer puts it. An npm install runs under `node` and is not recognised.
- Terminals whose own program is Claude (no shell under it, such as an agent started with `hc run`) are left alone.
- Only terminals on this computer, not on other machines.

## License

MIT
