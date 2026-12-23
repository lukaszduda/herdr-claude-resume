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
// While sessions are coming back, a dialog over the window shows how far it is.
// The rest of the time the mod draws nothing: it sits in the layout as an empty
// floating block.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  checking, closeOverlay, exec, hc, home, notify, openOverlay, props, readTextFile,
  setShared, shared, theme, window as appWindow,
} from "herdr";

const EVERY_MS = 30000; // how often sessions are noted
const SOON_MS = 1000; // the next look while sessions are coming back
const FIRST_MS = 300; // the first look after the mod starts
const STARTUP_MS = 20000; // herdr-core may still be bringing terminals back this long after the start,
const STARTUP_LOOK_MS = 2000; // so look this often until then
const MAX_PER_LOOK = 4; // Claudes started in one look
const SHELL_AGE_S = 1; // a recovered shell is typed into once it is this old (hc waits for its prompt too)
const POWERSHELL_AGE_S = 3; // PowerShell needs longer to start
const START_TIMEOUT_MS = 20000; // how long a tab may take to show Claude
const PROGRESS = "claude-resume.progress"; // shared state: what the dialog shows
const MAX_ROWS = 8;
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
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

// ps etime, "[[dd-]hh:]mm:ss" -> seconds. Unreadable counts as old enough.
function etimeSeconds(etime) {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(etime);
  if (!m) return Infinity;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

// "2026-12-23T11:14:12.7622437Z" -> seconds since then. Unreadable counts as old enough.
function isoAgeSeconds(start) {
  const ms = Date.parse(String(start).replace(/(\.\d{3})\d+/, "$1"));
  return Number.isFinite(ms) ? (Date.now() - ms) / 1000 : Infinity;
}

// pid -> { start, age }. The start time tells a pid reused after a reboot from
// the old shell; the age, in seconds, tells whether a new shell has had time to start.
async function processes(pids) {
  const out = {};
  const ids = pids.filter((p) => Number.isInteger(p) && p > 0);
  if (!ids.length) return out;
  if (onWindows()) {
    const r = await exec("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { '{0} {1}' -f $_.Id, $_.StartTime.ToUniversalTime().ToString('o') }`,
    ]);
    for (const line of r.stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
      if (m) out[m[1]] = { start: m[2], age: isoAgeSeconds(m[2]) };
    }
    return out;
  }
  const r = await exec("env", ["LC_ALL=C", "ps", "-o", "pid=,etime=,lstart=", "-p", ids.join(",")]);
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m) out[m[1]] = { start: m[3], age: etimeSeconds(m[2]) };
  }
  return out;
}

function sessionFile(pid) {
  const sep = onWindows() ? "\\" : "/";
  return [home(), ".claude", "sessions", `${pid}.json`].join(sep);
}

const unsettled = (item) => item.state === "waiting" || item.state === "starting";

export default class ClaudeResume extends View {
  init(initProps, cx) {
    // The same mod is opened as the progress dialog, with props { role: "progress" }.
    // A copy in an overlay never runs the looks: there must be one of those only.
    const own = props() ?? initProps ?? {};
    this.dialog = own.role === "progress" || Boolean(own.overlay);
    if (this.dialog) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      if (checking()) return;
      const id = own.overlay;
      // Never leave the window dimmed: close once there is nothing to show,
      // and after a while whatever happens.
      cx.timer.every(1000, () => { if (!shared(PROGRESS)) closeOverlay(id); });
      cx.timer.after(START_TIMEOUT_MS + 15000, () => closeOverlay(id));
      return;
    }

    this.busy = false;
    this.queued = false;
    this.started = Date.now();
    this.items = {}; // address -> { name, state, since }: tabs coming back right now
    this.overlay = null;
    this.published = null;
    this.closing = false;
    if (checking()) return;
    // Left over from before a reload or a restart; an open dialog closes itself.
    if (shared(PROGRESS)) setShared(PROGRESS, null);
    cx.timer.after(FIRST_MS, (cx) => this.look(cx));
    cx.timer.every(EVERY_MS, (cx) => this.look(cx));
  }

  look(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      let soon = false;
      try {
        soon = await this.sync();
      } catch (e) {
        console.log(`claude-resume: ${e?.message ?? e}`);
        soon = Object.keys(this.items).length > 0;
      } finally {
        this.busy = false;
      }
      const delay = soon ? SOON_MS : Date.now() - this.started < STARTUP_MS ? STARTUP_LOOK_MS : 0;
      if (!delay || this.queued) return;
      this.queued = true;
      cx.timer.after(delay, (cx) => {
        this.queued = false;
        this.look(cx);
      });
    });
  }

  // One look at every terminal. Returns true when the next look should come soon.
  async sync() {
    const listed = (await json(["ls"])).terminals ?? [];
    const terms = [];
    for (const l of listed) {
      if (l.state !== "live" || l.address.includes("/")) continue;
      try { terms.push(await json(["get", l.address])); } catch { /* gone since the listing */ }
    }
    const procs = await processes(terms.map((t) => t.pid));
    const seen = new Set();
    const sends = [];

    for (const t of terms) {
      const proc = procs[t.pid];
      if (!proc) continue;
      seen.add(t.address);
      const shell = `${t.pid}@${proc.start}`;
      const labels = t.labels ?? {};
      const fg = t.foreground;
      const item = this.items[t.address];

      if (fg && fg.pid !== t.pid && isClaude(fg)) {
        if (item) item.state = "ready";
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
      if (!id) {
        if (item && unsettled(item)) item.state = "failed";
        continue;
      }
      // Only act on an idle shell: another program may be running after Claude,
      // and a terminal whose own program is Claude is not a shell at all.
      if (!fg || fg.pid !== t.pid || isClaude(fg)) continue;

      if (labels["claude.shell"] === shell) {
        // Just typed into: Claude needs a moment to take the tab over.
        if (item?.state === "starting") continue;
        // Same shell, Claude gone: the person left it. Forget the session.
        await hc(["label", t.address, "claude.session=", "claude.cwd=", "claude.shell="]);
        continue;
      }

      // A new shell: the terminal was recovered.
      if (!SESSION_ID.test(id)) continue;
      const entry = item ?? (this.items[t.address] = { name: t.title || labels.where || t.address, state: "waiting", since: Date.now() });
      if (entry.state !== "waiting") {
        entry.state = "waiting";
        entry.since = Date.now();
      }
      // Dim the window before typing, so nobody starts a line in these shells.
      this.publish();
      // Give the shell a moment to start, and start only a few Claudes at once.
      if (proc.age < (isPowerShell(fg) ? POWERSHELL_AGE_S : SHELL_AGE_S) || sends.length >= MAX_PER_LOOK) continue;
      entry.state = "starting";
      entry.since = Date.now();
      const failed = (e) => {
        console.log(`claude-resume: ${t.address}: ${e?.message ?? e}`);
        entry.state = "failed";
      };
      try {
        // Point the labels at this shell first, so it is never resumed twice.
        await hc(["label", t.address, `claude.shell=${shell}`]);
      } catch (e) {
        failed(e);
        continue;
      }
      // hc waits until the shell is quiet before it types: let the tabs wait side by side.
      sends.push(hc(["send", t.address, resumeCommand(fg, labels["claude.cwd"], id)]).catch(failed));
    }
    if (sends.length) {
      this.publish();
      await Promise.all(sends);
    }

    const now = Date.now();
    for (const [address, item] of Object.entries(this.items)) {
      if (!seen.has(address)) delete this.items[address]; // its tab was closed
      else if (unsettled(item) && now - item.since > START_TIMEOUT_MS) item.state = "failed";
    }
    const items = Object.values(this.items);
    if (!items.length) {
      this.hide();
      return false;
    }
    if (items.some(unsettled)) {
      this.closing = false;
      this.publish();
      return true;
    }
    // All settled: show the finished state for one more look, then close.
    if (!this.closing) {
      this.closing = true;
      this.publish();
      return true;
    }
    this.closing = false;
    this.items = {};
    this.hide();
    const failed = items.filter((i) => i.state === "failed").map((i) => i.name);
    const ready = items.filter((i) => i.state === "ready").map((i) => i.name);
    if (failed.length) {
      notify({ title: "Some Claude sessions did not come back", body: failed.join(", "), level: "warning" });
    } else {
      notify({ title: ready.length === 1 ? "Claude session is back" : `${ready.length} Claude sessions are back`, body: ready.join(", "), level: "success" });
    }
    return false;
  }

  // Shows the current items in the dialog, opening it the first time.
  publish() {
    const items = Object.values(this.items).map(({ name, state }) => ({ name, state }));
    const text = JSON.stringify(items);
    if (text !== this.published) {
      this.published = text;
      setShared(PROGRESS, { items });
    }
    // Opened once per recovery: if the person hid it with Esc, it stays hidden.
    if (!this.overlay) {
      this.overlay = openOverlay({ mod: "claude-resume", props: { role: "progress" }, kind: "dialog", modal: true, width: 440 });
    }
  }

  hide() {
    if (this.overlay) closeOverlay(this.overlay);
    this.overlay = null;
    if (this.published !== null) setShared(PROGRESS, null);
    this.published = null;
  }

  render() {
    if (!this.dialog) return div();
    const t = theme();
    const items = shared(PROGRESS)?.items ?? [];
    const total = items.length;
    const settled = items.filter((i) => !unsettled(i)).length;
    const done = total > 0 && settled === total;
    const weight = { waiting: 0, starting: 0.5, ready: 1, failed: 1 };
    const share = total ? items.reduce((sum, i) => sum + (weight[i.state] ?? 0), 0) / total : 0;
    const mark = {
      waiting: () => div().text_color(t.dim).child("○"),
      starting: () => div().text_color(t.working).frames(SPIN, 90),
      ready: () => div().text_color(t.done).child("✓"),
      failed: () => div().text_color(t.blocked).child("✕"),
    };
    const word = { waiting: "waiting", starting: "starting", ready: "ready", failed: "did not start" };
    const rows = items.slice(0, MAX_ROWS).map((i, n) =>
      h_flex().id(`row-${n}`).gap(10).items_center()
        .child(div().w(14).flex_none().child((mark[i.state] ?? mark.waiting)()))
        .child(div().flex_1().min_w(0).truncate().text_color(i.state === "waiting" ? t.muted : t.foreground).child(i.name))
        .child(div().flex_none().text_size(12).text_color(i.state === "failed" ? t.blocked : t.dim).child(word[i.state] ?? "")));
    return v_flex()
      .id("claude-resume-progress")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        // Keys stay here while the shells are typed into; Esc hides the dialog.
        if (e.key === "escape") closeOverlay(props().overlay);
        cx.stop_propagation();
      })
      .w_full()
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center().gap(10)
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(done ? "Claude sessions are back" : "Resuming Claude sessions"))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(total ? `${settled} of ${total}` : "")))
      .child(div().text_color(t.muted).child("Your terminals came back after a reboot or a Herdr restart. Claude is starting again in the tabs where it was running."))
      .child(h_flex().w_full().h(6).rounded(3).bg(t.raised).overflow_hidden()
        .child(div().h(6).rounded(3).bg(t.accent).w(`${Math.max(4, Math.round(share * 100))}%`).transition("width", 250)))
      .child(v_flex().gap(6).children(rows))
      .when(total > MAX_ROWS, (el) => el.child(div().text_size(12).text_color(t.dim).child(`and ${total - MAX_ROWS} more`)))
      .child(div().text_size(11).text_color(t.dim).child("Esc hides this. The tabs keep loading."));
  }
}
