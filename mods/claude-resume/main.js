// Resumes Claude Code sessions after a reboot or a herdr-core restart.
//
// While Claude runs in a tab, its session id is kept on the terminal as labels
// (claude.session, claude.cwd, claude.shell). herdr-core stores labels with the
// terminal, so they survive a reboot. When a labelled terminal comes back as a
// fresh shell, this mod types `claude --resume <id>` into it. Leaving Claude
// yourself (/exit) keeps the same shell, so the labels are dropped instead.
//
// macOS and Linux: POSIX shells, start times from `ps`.
// Windows: PowerShell (powershell.exe or pwsh), start times from Get-Process.
//
// Draws nothing: it sits in the layout as an empty floating block.

import { View, div } from "gpui-kit";
import { checking, exec, hc, home, notify, readTextFile, window as appWindow } from "herdr";

const EVERY_MS = 30000; // how often sessions are noted
const SOON_MS = 5000; // the next look while a recovered terminal waits
const FIRST_MS = 3000;
const MAX_PER_CYCLE = 4;
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

let platform;
const onWindows = () => {
  if (platform === undefined) platform = appWindow().platform;
  return platform === "windows";
};

// "/usr/local/bin/claude", "C:\...\claude.EXE", "-zsh" -> "claude", "claude", "-zsh"
const program = (path) => String(path ?? "").split(/[\\/]/).pop().replace(/\.exe$/i, "").toLowerCase();
const isClaude = (fg) => program(fg?.argv?.[0]) === "claude";
const isPowerShell = (fg) => ["powershell", "pwsh"].includes(program(fg?.argv?.[0] || fg?.name));

const posixQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// PowerShell also treats curly single quotes as quotes; doubling escapes any of them.
const psQuote = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

function resumeCommand(fg, cwd, id) {
  if (isPowerShell(fg)) {
    return cwd
      ? `Set-Location -LiteralPath ${psQuote(cwd)}; if ($?) { claude --resume ${id} }`
      : `claude --resume ${id}`;
  }
  return `${cwd ? `cd -- ${posixQuote(cwd)} && ` : ""}claude --resume ${id}`;
}

async function json(args) {
  const r = await hc([...args, "--json"]);
  return JSON.parse(r.stdout);
}

// pid -> start time, so a pid reused after a reboot is not taken for the old shell.
async function startTimes(pids) {
  const out = {};
  const ids = pids.filter((p) => Number.isInteger(p) && p > 0);
  if (!ids.length) return out;
  const r = onWindows()
    ? await exec("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1}' -f $_.Id, $_.StartTime.ToUniversalTime().ToString('o') }`,
      ])
    : await exec("env", ["LC_ALL=C", "ps", "-o", "pid=,lstart=", "-p", ids.join(",")]);
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function sessionFile(pid) {
  const sep = onWindows() ? "\\" : "/";
  return [home(), ".claude", "sessions", `${pid}.json`].join(sep);
}

export default class ClaudeResume extends View {
  init(_props, cx) {
    this.busy = false;
    this.waiting = {}; // address -> new shell seen once, resumed on the next cycle
    if (checking()) return;
    cx.timer.after(FIRST_MS, (cx) => this.cycle(cx));
    cx.timer.every(EVERY_MS, (cx) => this.cycle(cx));
  }

  cycle(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      let pending = false;
      try {
        pending = await this.sync();
      } catch (e) {
        console.log(`claude-resume: ${e?.message ?? e}`);
      } finally {
        this.busy = false;
      }
      if (pending) cx.timer.after(SOON_MS, (cx) => this.cycle(cx));
    });
  }

  async sync() {
    const listed = (await json(["ls"])).terminals ?? [];
    const terms = [];
    for (const l of listed) {
      if (l.state !== "live" || l.address.includes("/")) continue;
      terms.push(await json(["get", l.address]));
    }
    const started = await startTimes(terms.map((t) => t.pid).filter(Boolean));
    const resumed = [];
    let pending = false;

    for (const t of terms) {
      const start = started[t.pid];
      if (!start) continue;
      const shell = `${t.pid}@${start}`;
      const labels = t.labels ?? {};
      const fg = t.foreground;

      if (fg && fg.pid !== t.pid && isClaude(fg)) {
        delete this.waiting[t.address];
        const text = await readTextFile(sessionFile(fg.pid));
        let s = null;
        try { s = text ? JSON.parse(text) : null; } catch { s = null; }
        if (!s || s.pid !== fg.pid || !SESSION_ID.test(s.sessionId ?? "")) continue;
        const cwd = s.cwd ?? fg.cwd ?? t.cwd ?? "";
        if (labels["claude.session"] !== s.sessionId || labels["claude.cwd"] !== cwd || labels["claude.shell"] !== shell) {
          await hc(["label", t.address, `claude.session=${s.sessionId}`, `claude.cwd=${cwd}`, `claude.shell=${shell}`]);
        }
        continue;
      }

      const id = labels["claude.session"];
      if (!id) continue;
      // Only act on an idle shell: another program may be running after Claude,
      // and a terminal whose own program is Claude is not a shell at all.
      if (!fg || fg.pid !== t.pid || isClaude(fg)) continue;

      if (labels["claude.shell"] === shell) {
        // Same shell, Claude gone: the person left it. Forget the session.
        delete this.waiting[t.address];
        await hc(["label", t.address, "claude.session=", "claude.cwd=", "claude.shell="]);
        continue;
      }

      // A new shell: the terminal was recovered. Give it a moment to start up.
      if (this.waiting[t.address] !== shell) {
        this.waiting[t.address] = shell;
        pending = true;
        continue;
      }
      if (!SESSION_ID.test(id)) continue;
      if (resumed.length >= MAX_PER_CYCLE) {
        pending = true;
        continue;
      }
      delete this.waiting[t.address];
      // Point the labels at this shell first, so it is never resumed twice.
      await hc(["label", t.address, `claude.shell=${shell}`]);
      await hc(["send", t.address, resumeCommand(fg, labels["claude.cwd"], id)]);
      resumed.push(t.title || labels.where || t.address);
    }

    if (resumed.length) {
      notify({ title: "Resuming Claude sessions", body: resumed.join(", "), level: "info" });
    }
    return pending;
  }

  render() {
    return div();
  }
}
