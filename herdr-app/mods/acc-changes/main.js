import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, appHome, checking, run } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25);
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue;
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

function parseNumstat(stdout) {
  const map = {};
  for (const entry of (stdout ?? "").split("\0")) {
    const [a, d, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    const p = parts.join("\t");
    map[p] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
  }
  return map;
}

function statusBadgeMeta(status) {
  if (status === "U") return { label: "CONF", bg: "#EF4444", fg: "#FFFFFF" };
  if (status === "A") return { label: "NEW", bg: "#A3E635", fg: "#09090B" };
  if (status === "D") return { label: "DEL", bg: "#EF4444", fg: "#FFFFFF" };
  if (status === "R") return { label: "REN", bg: "#22D3EE", fg: "#09090B" };
  return { label: "MOD", bg: "#FACC15", fg: "#09090B" };
}

function actionBtn(label, onClick, opts = {}) {
  const disabled = Boolean(opts.disabled);
  const accent = opts.danger ? "#EF4444" : opts.primary ? "#A3E635" : "#52525B";
  const bg = disabled ? "#18181B" : opts.danger ? "#3B0D0D" : opts.primary ? "#A3E635" : "#14141A";
  const fg = disabled ? "#52525B" : opts.danger ? "#FCA5A5" : opts.primary ? "#09090B" : "#FAFAFA";
  return h_flex()
    .h(opts.h ?? 22)
    .px(opts.px ?? 7)
    .flex_none()
    .items_center()
    .justify_center()
    .bg(bg)
    .border_1()
    .border_color(disabled ? "#27272A" : accent)
    .text_size(opts.textSize ?? 9.5)
    .font_bold()
    .text_color(fg)
    .when(!disabled, (el) =>
      el.cursor_pointer()
        .hover((s) => s.border_color(opts.danger ? "#EF4444" : "#A3E635").bg(opts.primary ? "#BEF264" : "#1F1F29"))
        .on_click(onClick)
    )
    .child(label);
}

export default class Changes extends View {
  init(_props, cx) {
    this.staged = [];
    this.unstaged = [];
    this.rows = [];
    this.longest = 0;
    this.gutterChars = 4;
    this.message = "";
    this.branch = "";
    this.ahead = 0;
    this.behind = 0;
    this.hasUpstream = false;
    this.viewMode = "changes";
    this.commits = [];
    this.historyQuery = "";
    this.historyTyping = false;
    this.selectedCommit = null;
    this.commitPreview = [];
    this.confirmDiscard = null;
    this.open = null;
    this.openArea = "unstaged";
    this.note = null;
    this.noteIsError = false;
    this.busyAction = null;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Commit message…" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.historyInput = InputState.new({ placeholder: "Cari commit (pesan / hash / author)…" });
    this.historyInput.on("change", (_e, cx) => {
      this.historyQuery = this.historyInput.value();
      cx.notify();
    });
    this.historyInput.on("focus", (_e, cx) => { this.historyTyping = true; cx.notify(); });
    this.historyInput.on("blur", (_e, cx) => { this.historyTyping = false; cx.notify(); });
    this.mrs = [];
    this.mrLoaded = false;
    this.mrLoading = false;
    this.mrError = null;
    this.showNewMr = false;
    this.mrDraft = false;
    this.confirmMergeIid = null;
    this.mrSourceInput = InputState.new({ placeholder: "Source branch" });
    this.mrTargetInput = InputState.new({ placeholder: "Target branch (cth: main)" });
    this.mrTitleInput = InputState.new({ placeholder: "Judul Merge Request…" });
    this.mrDescInput = TextareaState.new({ placeholder: "Deskripsi MR (opsional)…", rows: 3 });
    this.mrDescInput.set_auto_grow(3, 6);
    this.projects = [];
    this.pickedProject = props()?.project ?? null;
    this.propFolder = props()?.folder ?? null;
    this.propFile = props()?.file ?? null;
    this.propArea = props()?.area ?? null;
    if (!checking()) {
      cx.spawn(async cx => {
        await this.loadProjects();
        this.refresh(cx);
        if (this.propFile) this.pick(this.propFile, this.propArea || "unstaged", cx);
        cx.notify();
      });
      cx.timer.every(500, cx => this.refreshIfDue(cx));
      cx.timer.every(5000, cx => {
        if (window()?.visible === false) return;
        this.loadProjects().finally(() => cx.notify());
      });
    }
    this.refresh(cx);
  }

  allFiles() {
    return [...this.staged, ...this.unstaged];
  }

  async loadProjects() {
    try {
      const raw = await readTextFile(`${appHome()}/orchestration.json`);
      const parsed = raw ? JSON.parse(raw) : {};
      this.projects = Object.entries(parsed?.projects ?? {});
      if (this.pickedProject && !this.projects.some(([id]) => id === this.pickedProject)) {
        this.pickedProject = null;
      }
    } catch {
      // Keep last valid list
    }
  }

  effectiveLocation() {
    if (this.propFolder) {
      return { cwd: this.propFolder, on: null, space: null };
    }
    if (this.pickedProject) {
      const found = this.projects.find(([id]) => id === this.pickedProject);
      if (found?.[1]?.folder) {
        return { cwd: found[1].folder, on: found[1].machine ?? null, space: null };
      }
    }
    return location();
  }

  openDiffInTab(filePath, area = "unstaged") {
    if (!filePath || !this.root) return;
    const base = filePath.split("/").pop() || filePath;
    run("tab.new", {
      name: `diff: ${base}`,
      mod: "acc-changes",
      props: {
        project: this.pickedProject,
        folder: this.root,
        file: filePath,
        area,
      },
    });
  }

  effectiveKey() {
    return JSON.stringify({ picked: this.pickedProject, ...this.effectiveLocation() });
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && this.effectiveKey() === context.key;
  }

  setNote(text, isError = false) {
    this.note = text;
    this.noteIsError = isError;
  }

  refresh(cx, force = false) {
    const { cwd, on } = this.effectiveLocation(), next = this.effectiveKey();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 };
      this.root = null;
      this.staged = [];
      this.unstaged = [];
      this.open = null;
      this.openArea = "unstaged";
      this.branch = "";
      this.ahead = 0;
      this.behind = 0;
      this.hasUpstream = false;
      this.commits = [];
      this.historyQuery = "";
      this.historyInput.set_value("");
      this.selectedCommit = null;
      this.commitPreview = [];
      this.mrs = [];
      this.mrLoaded = false;
      this.mrError = null;
      this.showNewMr = false;
      this.confirmMergeIid = null;
      this.confirmDiscard = null;
      this.setLines([]);
      this.message = "";
      this.input.set_value("");
      this.error = null;
      this.note = null;
      this.noteIsError = false;
      this.closed = false;
      this.limited = false;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) {
          this.root = null;
          this.staged = [];
          this.unstaged = [];
          this.branch = "";
          this.commits = [];
          this.setLines([]);
          this.open = null;
          this.error = "Not a git repository";
          return;
        }
        const root = top.stdout.trim();
        const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);

        const [branchRes, abRes, logRes, scan] = await Promise.all([
          git(["branch", "--show-current"]),
          git(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]),
          git(["log", "-n", "50", "--pretty=format:%h%x09%an%x09%cr%x09%s"]),
          repoStatus(root, on, request, cx, () => this.context === context),
        ]);
        if (!scan || !this.current(context)) return;

        const branch = branchRes.code === 0 ? branchRes.stdout.trim() : "";
        let ahead = 0, behind = 0, hasUpstream = false;
        if (abRes.code === 0) {
          const parts = abRes.stdout.trim().split(/\s+/);
          if (parts.length === 2) {
            ahead = Number(parts[0]) || 0;
            behind = Number(parts[1]) || 0;
            hasUpstream = true;
          }
        }
        const commits = logRes.code === 0 && logRes.stdout.trim()
          ? logRes.stdout.trim().split(/\r?\n/).map((line) => {
            const [hash, author, time, ...subjectParts] = line.split("\t");
            return { hash, author, time, subject: subjectParts.join("\t") };
          })
          : [];

        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;

        const entries = status.stdout.split("\0").filter(Boolean);
        const shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = (await git(["rev-parse", "--verify", "HEAD"])).code === 0;

        let stagedStats = {}, unstagedStats = {};
        if (tracked) {
          const [cachedRes, wtRes] = await Promise.all([
            git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
            git(["diff", "--numstat", "-z", "--no-renames"]),
          ]);
          if (cachedRes.code === 0) stagedStats = parseNumstat(cachedRes.stdout);
          if (wtRes.code === 0) unstagedStats = parseNumstat(wtRes.stdout);
        }

        const staged = [], unstaged = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2);
          const p = entry.slice(3);
          const idx = xy[0];
          const wt = xy[1];
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const fresh = xy === "??";

          if (conflict) {
            unstaged.push({ path: p, area: "unstaged", status: "U", fresh: false, ...(unstagedStats[p] ?? { add: 0, del: 0 }) });
            continue;
          }
          if (idx !== " " && idx !== "?") {
            staged.push({ path: p, area: "staged", status: idx === "C" ? "A" : idx, fresh: false, ...(stagedStats[p] ?? { add: 0, del: 0 }) });
          }
          if (fresh || wt !== " ") {
            unstaged.push({ path: p, area: "unstaged", status: fresh ? "A" : wt, fresh, ...(unstagedStats[p] ?? { add: 0, del: 0 }) });
          }
        }

        if (!this.current(context)) return;
        this.root = root;
        this.on = on;
        this.hasHead = hasHead;
        this.branch = branch || "HEAD";
        this.ahead = ahead;
        this.behind = behind;
        this.hasUpstream = hasUpstream;
        this.commits = commits;
        this.staged = staged;
        this.unstaged = unstaged;
        this.limited = entries.length > 1000;
        this.error = null;

        const all = this.allFiles();
        if (this.open && !all.some((f) => f.path === this.open && f.area === this.openArea)) {
          this.open = null;
          this.setLines([]);
        }
        if (!this.open && !this.closed && all.length) {
          this.open = all[0].path;
          this.openArea = all[0].area;
        }
        if (this.open) {
          try { await this.load(this.open, this.openArea, context); }
          catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async load(filePath, area, context) {
    const list = area === "staged" ? this.staged : this.unstaged;
    const file = list.find((f) => f.path === filePath);
    const root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh) {
      const text = await readTextFile(`${root}/${filePath}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const args = area === "staged"
        ? ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-color", "--", filePath]
        : ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--", filePath];
      const r = await exec("git", [...READ, ...args], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n");
      const first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open === filePath && this.openArea === area) {
      this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
    }
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  pick(filePath, area, cx) {
    if (this.open === filePath && this.openArea === area) {
      this.open = null;
      this.setLines([]);
      this.closed = true;
    } else {
      this.open = filePath;
      this.openArea = area;
      this.closed = false;
      this.setLines([]);
      const context = this.context;
      cx.spawn(async (cx) => {
        try { await this.load(filePath, area, context); }
        catch (e) { if (this.current(context) && this.open === filePath) this.setNote(`Cannot preview diff: ${e}`, true); }
        cx.notify();
      });
    }
    this.confirmDiscard = null;
    this.note = null;
    cx.notify();
  }

  runGitAction(label, argsList, cx, onSuccessNote = null) {
    if (!this.root || this.busy) return;
    const root = this.root, on = this.on, context = this.context;
    this.busy = true;
    this.busyAction = label;
    this.note = null;
    this.confirmDiscard = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of argsList) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${label} gagal`).trim());
        }
        if (this.current(context) && onSuccessNote) this.setNote(onSuccessNote, false);
      } catch (e) {
        if (this.current(context)) this.setNote(`${label} gagal: ${e}`, true);
      } finally {
        this.busy = false;
        this.busyAction = null;
        this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  stageFile(filePath, cx) {
    this.runGitAction("Stage", [["add", "--", filePath]], cx);
  }

  unstageFile(filePath, cx) {
    const args = this.hasHead ? ["restore", "--staged", "--", filePath] : ["rm", "--cached", "--", filePath];
    this.runGitAction("Unstage", [args], cx);
  }

  stageAll(cx) {
    this.runGitAction("Stage All", [["add", "-A"]], cx);
  }

  unstageAll(cx) {
    const args = this.hasHead ? ["restore", "--staged", "."] : ["rm", "--cached", "-r", "."];
    this.runGitAction("Unstage All", [args], cx);
  }

  discardFile(file, cx) {
    if (this.confirmDiscard !== file.path) {
      this.confirmDiscard = file.path;
      this.setNote(`Klik OK? sekali lagi untuk buang perubahan ${file.path}`, false);
      cx.notify();
      return;
    }
    const args = file.fresh
      ? ["clean", "-fd", "--", file.path]
      : ["checkout", "--", file.path];
    this.runGitAction("Discard", [args], cx, `Perubahan dibuang: ${file.path}`);
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== this.effectiveKey()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    const shouldStageAll = this.staged.length === 0;
    const commands = shouldStageAll ? [["add", "-A"], ["commit", "-m", message]] : [["commit", "-m", message]];
    this.busy = true;
    this.busyAction = "Commit";
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of commands) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) {
          this.message = "";
          this.input.set_value("");
          this.setNote(shouldStageAll ? "Stage all & commit berhasil." : "Commit staged berhasil.", false);
        }
      } catch (e) {
        if (this.current(context)) this.setNote(`Commit gagal: ${e}`, true);
      } finally {
        this.busy = false;
        this.busyAction = null;
        this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  pickCommit(hash, cx) {
    if (this.selectedCommit === hash) {
      this.selectedCommit = null;
      this.commitPreview = [];
      cx.notify();
      return;
    }
    this.selectedCommit = hash;
    this.commitPreview = [];
    const root = this.root, on = this.on, context = this.context;
    cx.spawn(async (cx) => {
      const r = await exec("git", [...READ, "show", "--stat", "--no-color", hash], { cwd: root, on });
      if (this.current(context) && this.selectedCommit === hash) {
        this.commitPreview = r.code === 0 ? r.stdout.replace(/\n$/, "").split("\n") : [r.stderr || "Gagal membaca commit"];
      }
      cx.notify();
    });
    cx.notify();
  }

  async runGlab(args) {
    const opts = { cwd: this.root, on: this.on };
    const candidates = [
      "glab",
      "C:\\Users\\Ardiansyah\\AppData\\Local\\Programs\\glab\\glab.exe",
      "C:\\Program Files\\glab\\glab.exe",
    ];
    let lastErr = null;
    for (const bin of candidates) {
      try {
        return await exec(bin, args, opts);
      } catch (err) {
        lastErr = err;
        if (!String(err).toLowerCase().includes("not found")) break;
      }
    }
    return { code: 1, stdout: "", stderr: String(lastErr ?? "glab not found") };
  }

  loadMrs(cx) {
    if (!this.root || this.mrLoading) return;
    const context = this.context;
    this.mrLoading = true;
    this.mrError = null;
    this.confirmMergeIid = null;
    cx.spawn(async (cx) => {
      try {
        const r = await this.runGlab(["mr", "list", "-F", "json"]);
        if (!this.current(context)) return;
        if (r.code !== 0) {
          this.mrs = [];
          this.mrError = (r.stderr || r.stdout || "glab gagal dijalankan (pastikan sudah restart Herdr jika baru install glab).").trim();
        } else {
          const parsed = r.stdout.trim() ? JSON.parse(r.stdout) : [];
          this.mrs = Array.isArray(parsed) ? parsed : [];
          this.mrLoaded = true;
        }
      } catch (e) {
        if (this.current(context)) {
          this.mrs = [];
          this.mrError = `Gagal parse daftar MR: ${e}`;
        }
      } finally {
        if (this.current(context)) this.mrLoading = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  toggleNewMr(cx) {
    this.showNewMr = !this.showNewMr;
    if (this.showNewMr) {
      if (!(this.mrSourceInput.value?.() ?? "").trim() && this.branch) {
        this.mrSourceInput.set_value(this.branch);
      }
      if (!(this.mrTargetInput.value?.() ?? "").trim()) {
        this.mrTargetInput.set_value("main");
      }
    }
    this.note = null;
    cx.notify();
  }

  createMr(cx) {
    if (!this.root || this.busy) return;
    const source = (this.mrSourceInput.value?.() ?? "").trim() || this.branch;
    const target = (this.mrTargetInput.value?.() ?? "").trim() || "main";
    const title = (this.mrTitleInput.value?.() ?? "").trim();
    const desc = (this.mrDescInput.value?.() ?? "").trim();
    if (!title) {
      this.setNote("Judul MR tidak boleh kosong.", true);
      cx.notify();
      return;
    }
    const args = [
      "mr", "create",
      "--source-branch", source,
      "--target-branch", target,
      "--title", title,
      "--yes",
      "--no-editor",
    ];
    if (desc) args.push("--description", desc);
    if (this.mrDraft) args.push("--draft");

    const context = this.context;
    this.busy = true;
    this.busyAction = "NewMR";
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        const r = await this.runGlab(args);
        if (!this.current(context)) return;
        if (r.code !== 0) {
          this.setNote(`Gagal buat MR: ${(r.stderr || r.stdout).trim()}`, true);
        } else {
          this.mrTitleInput.set_value("");
          this.mrDescInput.set_value("");
          this.mrDraft = false;
          this.showNewMr = false;
          this.setNote(`MR berhasil dibuat (${source} → ${target}).`, false);
          this.loadMrs(cx);
        }
      } finally {
        this.busy = false;
        this.busyAction = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  mergeMr(iid, cx) {
    if (!this.root || this.busy) return;
    if (this.confirmMergeIid !== iid) {
      this.confirmMergeIid = iid;
      this.setNote(`Klik OK? sekali lagi untuk merge MR !${iid}`, false);
      cx.notify();
      return;
    }
    const context = this.context;
    this.busy = true;
    this.busyAction = "Merge";
    this.confirmMergeIid = null;
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        const r = await this.runGlab(["mr", "merge", String(iid), "--yes"]);
        if (!this.current(context)) return;
        if (r.code !== 0) {
          this.setNote(`Gagal merge !${iid}: ${(r.stderr || r.stdout).trim()}`, true);
        } else {
          this.setNote(`MR !${iid} berhasil di-merge.`, false);
          this.loadMrs(cx);
        }
      } finally {
        this.busy = false;
        this.busyAction = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  openMrUrl(url) {
    if (!url) return;
    exec("explorer.exe", [url]).catch(() => {});
  }

  renderMrs() {
    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        h_flex()
          .flex_none()
          .px(8)
          .py(6)
          .gap(6)
          .items_center()
          .bg("#0B0B0F")
          .border_b(1)
          .border_color("#3F3F46")
          .child(div().flex_1().text_size(10).font_bold().text_color("#A1A1AA").child(`OPEN MERGE REQUESTS (${this.mrs.length})`))
          .child(actionBtn(this.mrLoading ? "…" : "↻", (_e, cx) => this.loadMrs(cx), { h: 22, px: 7, disabled: this.mrLoading }))
          .child(actionBtn(this.showNewMr ? "BATAL" : "+ NEW MR", (_e, cx) => this.toggleNewMr(cx), { h: 22, px: 8, primary: !this.showNewMr }))
      )
      .when(this.showNewMr, (el) =>
        el.child(
          v_flex()
            .flex_none()
            .p(8)
            .gap(6)
            .bg("#14141A")
            .border_b(1)
            .border_color("#A3E635")
            .child(
              h_flex()
                .w_full()
                .gap(6)
                .child(
                  v_flex()
                    .flex_1()
                    .gap(2)
                    .child(div().text_size(8.5).font_bold().text_color("#71717A").child("SOURCE BRANCH"))
                    .child(
                      div().h(28).px(8).flex().items_center().bg("#0B0B0F").border_1().border_color("#52525B")
                        .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                        .child(Input.new(this.mrSourceInput).h_full().text_size(11).text_color("#FAFAFA"))
                    )
                )
                .child(
                  v_flex()
                    .flex_1()
                    .gap(2)
                    .child(div().text_size(8.5).font_bold().text_color("#71717A").child("TARGET BRANCH"))
                    .child(
                      div().h(28).px(8).flex().items_center().bg("#0B0B0F").border_1().border_color("#52525B")
                        .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                        .child(Input.new(this.mrTargetInput).h_full().text_size(11).text_color("#FAFAFA"))
                    )
                )
            )
            .child(
              div().h(28).px(8).flex().items_center().bg("#0B0B0F").border_1().border_color("#52525B")
                .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .child(Input.new(this.mrTitleInput).h_full().text_size(11.5).text_color("#FAFAFA"))
            )
            .child(
              div().w_full().px(8).py(6).bg("#0B0B0F").border_1().border_color("#52525B")
                .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .child(Textarea.new(this.mrDescInput).w_full().text_size(11).text_color("#FAFAFA"))
            )
            .child(
              h_flex()
                .w_full()
                .gap(6)
                .items_center()
                .child(actionBtn(this.mrDraft ? "DRAFT: ON" : "DRAFT: OFF", (_e, cx) => { this.mrDraft = !this.mrDraft; cx.notify(); }, { h: 24, px: 8, primary: this.mrDraft }))
                .child(div().flex_1())
                .child(actionBtn(this.busyAction === "NewMR" ? "MEMBUAT…" : "CREATE MR", (_e, cx) => this.createMr(cx), { h: 24, px: 10, primary: true, disabled: this.busy }))
            )
        )
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("changes-mrs")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(8)
              .gap(6)
              .when(Boolean(this.mrError), (list) =>
                list.child(
                  div().p(9).bg("#3B0D0D").border_1().border_color("#EF4444").text_size(11).text_color("#FCA5A5").child(this.mrError)
                )
              )
              .when(!this.mrError && this.mrLoading && !this.mrs.length, (list) =>
                list.child(div().p(8).text_size(11).text_color("#A1A1AA").child("Memuat Merge Requests…"))
              )
              .when(!this.mrError && !this.mrLoading && !this.mrs.length, (list) =>
                list.child(div().p(8).text_size(11).text_color("#71717A").child("Tidak ada open Merge Request."))
              )
              .children(
                this.mrs.map((mr) => {
                  const isConfirming = this.confirmMergeIid === mr.iid;
                  return v_flex()
                    .id(`mr-${mr.iid}`)
                    .w_full()
                    .flex_none()
                    .p(9)
                    .gap(6)
                    .bg("#14141A")
                    .border_1()
                    .border_color(mr.draft ? "#FACC15" : "#3F3F46")
                    .hover((s) => s.border_color("#A3E635"))
                    .child(
                      h_flex()
                        .w_full()
                        .gap(6)
                        .items_center()
                        .child(div().px(5).h(18).flex().items_center().bg("#0B0B0F").border_1().border_color("#22D3EE").text_size(9.5).font_bold().text_color("#22D3EE").child(`!${mr.iid}`))
                        .when(Boolean(mr.draft), (r) =>
                          r.child(div().px(5).h(18).flex().items_center().bg("#FACC15").text_size(8.5).font_bold().text_color("#09090B").child("DRAFT"))
                        )
                        .child(div().flex_1().min_w(0).text_size(11.5).font_bold().text_color("#FAFAFA").truncate().child(mr.title ?? ""))
                    )
                    .child(
                      h_flex()
                        .w_full()
                        .gap(6)
                        .items_center()
                        .child(div().text_size(9.5).font_bold().text_color("#A3E635").truncate().child(`${mr.source_branch ?? "?"} → ${mr.target_branch ?? "?"}`))
                        .child(div().flex_1())
                        .child(div().text_size(9.5).text_color("#71717A").child(mr.author?.username ?? ""))
                    )
                    .child(
                      h_flex()
                        .w_full()
                        .gap(5)
                        .justify_end()
                        .when(Boolean(mr.web_url), (r) =>
                          r.child(actionBtn("OPEN ↗", () => this.openMrUrl(mr.web_url), { h: 20, px: 7, textSize: 9 }))
                        )
                        .child(actionBtn(isConfirming ? "OK?" : "MERGE", (_e, cx) => this.mergeMr(mr.iid, cx), { h: 20, px: 8, textSize: 9, primary: !isConfirming, danger: isConfirming, disabled: this.busy }))
                    );
                })
              )
          )
          .child(Scrollbar.vertical("changes-mrs").absolute().inset_0())
      );
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, size) {
    const height = rowHeight(size);
    if (kind === "@") {
      return h_flex().w_full().px(10).h(height).flex_none().items_center().truncate()
        .bg("#14141A").border_t(1).border_b(1).border_color("#3F3F46")
        .text_color("#22D3EE").font_bold().child(text);
    }
    const isAdd = kind === "+";
    const isDel = kind === "-";
    const rowBg = isAdd ? "#162A0A" : isDel ? "#2E1113" : "#0B0B0F";
    const barCol = isAdd ? "#A3E635" : isDel ? "#EF4444" : "#0B0B0F";
    const textCol = isAdd ? "#ECFCCB" : isDel ? "#FECACA" : "#D4D4D8";
    const signCol = isAdd ? "#A3E635" : isDel ? "#F87171" : "#52525B";
    return h_flex().w_full().h(height).flex_none().items_center().gap(8).bg(rowBg)
      .child(div().w(3).h_full().flex_none().bg(barCol))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(isAdd ? "#A3E635" : isDel ? "#F87171" : "#71717A").child(number === undefined ? "" : String(number)))
      .child(div().w(12).flex_none().font_bold().text_color(signCol).child(isAdd ? "+" : isDel ? "−" : " "))
      .child(div().flex_1().min_w(0).truncate().text_color(textCol).child(text));
  }

  renderFileRow(f) {
    const parts = f.path.split("/"), name = parts.pop();
    const st = statusBadgeMeta(f.status);
    const isOpen = this.open === f.path && this.openArea === f.area;
    const isConfirming = f.area === "unstaged" && this.confirmDiscard === f.path;
    return h_flex()
      .id(`change-${f.area}-${f.path}`)
      .h(32)
      .flex_none()
      .px(8)
      .gap(6)
      .items_center()
      .cursor_pointer()
      .bg(isOpen ? "#23291A" : "#14141A")
      .border_1()
      .border_color(isOpen ? "#A3E635" : "#3F3F46")
      .hover((s) => s.bg("#1F1F29").border_color(st.bg))
      .on_click((_e, cx) => this.pick(f.path, f.area, cx))
      .child(h_flex().w(36).h(18).flex_none().items_center().justify_center().bg(st.bg).border_1().border_color("#09090B").text_size(8.5).font_bold().text_color(st.fg).child(st.label))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .child(div().text_color("#71717A").text_size(11).truncate().child(parts.length ? parts.join("/") + "/" : ""))
          .child(div().max_w(260).min_w(0).font_bold().text_size(11.5).text_color("#FAFAFA").truncate().child(name))
      )
      .when(f.add > 0, (e) => e.child(div().px(4).h(18).flex().items_center().bg("#1A2E05").border_1().border_color("#A3E635").text_size(9).font_bold().text_color("#A3E635").child(`+${f.add}`)))
      .when(f.del > 0, (e) => e.child(div().px(4).h(18).flex().items_center().bg("#3B0D0D").border_1().border_color("#EF4444").text_size(9).font_bold().text_color("#FCA5A5").child(`−${f.del}`)))
      .when(!this.propFile && f.area === "staged", (e) =>
        e.child(actionBtn("−", (_e, cx) => { cx?.stop_propagation?.(); this.unstageFile(f.path, cx); }, { h: 18, px: 5, textSize: 10, disabled: this.busy }))
      )
      .when(!this.propFile && f.area === "unstaged", (e) =>
        e
          .child(actionBtn(isConfirming ? "OK?" : "↺", (_e, cx) => { cx?.stop_propagation?.(); this.discardFile(f, cx); }, { h: 18, px: 5, textSize: 9, danger: true, disabled: this.busy }))
          .child(actionBtn("+", (_e, cx) => { cx?.stop_propagation?.(); this.stageFile(f.path, cx); }, { h: 18, px: 5, textSize: 10, primary: true, disabled: this.busy }))
      )
      .when(!this.propFile, (e) =>
        e.child(actionBtn("TAB", (_e, cx) => { cx?.stop_propagation?.(); this.openDiffInTab(f.path, f.area); }, { h: 18, px: 5, textSize: 8.5 }))
      );
  }

  renderHistory() {
    const q = this.historyQuery.trim().toLowerCase();
    const filtered = q
      ? this.commits.filter((cm) =>
        `${cm.hash} ${cm.author} ${cm.subject}`.toLowerCase().includes(q)
      )
      : this.commits;

    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        h_flex()
          .flex_none()
          .p(8)
          .gap(6)
          .items_center()
          .bg("#0B0B0F")
          .border_b(1)
          .border_color("#3F3F46")
          .child(
            div()
              .id("history-search")
              .flex_1()
              .min_w(0)
              .h(28)
              .px(8)
              .flex()
              .items_center()
              .bg("#14141A")
              .border_1()
              .border_color(this.historyTyping ? "#A3E635" : "#3F3F46")
              .cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(Input.new(this.historyInput).h_full().text_size(11.5).text_color("#FAFAFA"))
          )
          .when(Boolean(q), (el) =>
            el.child(
              actionBtn("×", (_e, cx) => {
                this.historyQuery = "";
                this.historyInput.set_value("");
                cx.notify();
              }, { h: 28, px: 8, textSize: 12 })
            )
          )
          .child(
            div()
              .px(6)
              .h(28)
              .flex()
              .items_center()
              .bg("#14141A")
              .border_1()
              .border_color("#3F3F46")
              .text_size(9.5)
              .font_bold()
              .text_color("#A1A1AA")
              .child(`${filtered.length}/${this.commits.length}`)
          )
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("changes-history")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(8)
              .gap(6)
              .children(
                filtered.length
                  ? filtered.map((cm) => {
                    const selected = this.selectedCommit === cm.hash;
                    return v_flex()
                      .id(`commit-${cm.hash}`)
                      .w_full()
                      .flex_none()
                      .p(9)
                      .gap(5)
                      .bg(selected ? "#23291A" : "#14141A")
                      .border_1()
                      .border_color(selected ? "#A3E635" : "#3F3F46")
                      .hover((s) => s.border_color("#A3E635"))
                      .cursor_pointer()
                      .on_click((_e, cx) => this.pickCommit(cm.hash, cx))
                      .child(
                        h_flex()
                          .w_full()
                          .gap(7)
                          .items_center()
                          .child(div().px(5).h(18).flex().items_center().bg("#0B0B0F").border_1().border_color("#A3E635").text_size(9.5).font_bold().text_color("#A3E635").child(cm.hash))
                          .child(div().flex_1().min_w(0).text_size(11.5).font_bold().text_color("#FAFAFA").truncate().child(cm.subject))
                      )
                      .child(
                        h_flex()
                          .gap(8)
                          .child(div().text_size(9.5).text_color("#A1A1AA").child(cm.author))
                          .child(div().text_size(9.5).text_color("#71717A").child(cm.time))
                      )
                      .when(selected && this.commitPreview.length > 0, (el) =>
                        el.child(
                          v_flex()
                            .w_full()
                            .p(7)
                            .gap(2)
                            .bg("#0B0B0F")
                            .border_1()
                            .border_color("#3F3F46")
                            .children(this.commitPreview.slice(0, 40).map((line) =>
                              div().text_size(10).text_color("#D4D4D8").truncate().child(line)
                            ))
                        )
                      );
                  })
                  : [div().p(8).text_color("#71717A").text_size(11).child(q ? `Tidak ada commit yang cocok dengan "${this.historyQuery}".` : "Belum ada riwayat commit.")]
              )
          )
          .child(Scrollbar.vertical("changes-history").absolute().inset_0())
      );
  }

  render(cx) {
    if (this.effectiveKey() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size;
    const all = this.allFiles();
    const add = all.reduce((n, f) => n + f.add, 0);
    const del = all.reduce((n, f) => n + f.del, 0);
    const commitEnabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading && all.length > 0);
    const commitLabel = this.busyAction === "Commit"
      ? "COMMIT…"
      : this.staged.length > 0
        ? `COMMIT (${this.staged.length})`
        : "STAGE & COMMIT";
    const bare = props()?.bare === true;
    const pill = (label, active, onClick) =>
      h_flex().h(22).px(7).items_center().cursor_pointer()
        .bg(active ? "#A3E635" : "#14141A")
        .border_1().border_color(active ? "#A3E635" : "#3F3F46")
        .text_size(9.5).font_bold()
        .text_color(active ? "#09090B" : "#FAFAFA")
        .hover(s => s.border_color("#A3E635"))
        .on_click(onClick)
        .child(label.toUpperCase());

    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(0).bg("#0B0B0F").border_1().border_color("#3F3F46"))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && (this.typing || this.historyTyping)) { this.typing = false; this.historyTyping = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(
        h_flex().h(42).flex_none().px(10).gap(6).items_center().bg("#0B0B0F").border_b(1).border_color("#3F3F46")
          .child(div().w(7).h(7).bg("#A3E635"))
          .child(div().font_bold().text_size(12).child("CHANGES"))
          .when(Boolean(this.branch), (e) =>
            e.child(div().px(6).h(19).flex().items_center().bg("#14141A").border_1().border_color("#22D3EE").text_size(9.5).font_bold().text_color("#22D3EE").child(this.branch))
          )
          .when(this.hasUpstream && (this.ahead > 0 || this.behind > 0), (e) =>
            e.child(div().px(5).h(19).flex().items_center().bg("#14141A").border_1().border_color("#FACC15").text_size(9.5).font_bold().text_color("#FACC15").child(`↑${this.ahead} ↓${this.behind}`))
          )
          .child(div().flex_1())
          .child(div().text_size(10.5).font_bold().text_color("#A3E635").child(`+${add}`))
          .child(div().text_size(10.5).font_bold().text_color("#F87171").child(`−${del}`))
          .when(Boolean(this.open) && !this.propFile && this.viewMode === "changes", (e) =>
            e.child(actionBtn("OPEN TAB", () => this.openDiffInTab(this.open, this.openArea), { primary: true }))
          )
      )
      .when(!this.propFile && Boolean(this.root), (el) =>
        el.child(
          h_flex().w_full().px(8).py(5).gap(5).items_center().bg("#14141A").border_b(1).border_color("#3F3F46")
            .child(pill("Changes", this.viewMode === "changes", (_e, cx) => { this.viewMode = "changes"; cx.notify(); }))
            .child(pill(`History (${this.commits.length})`, this.viewMode === "history", (_e, cx) => { this.viewMode = "history"; cx.notify(); }))
            .child(pill(this.mrLoaded ? `MR (${this.mrs.length})` : "MR", this.viewMode === "mr", (_e, cx) => {
              this.viewMode = "mr";
              if (!this.mrLoaded && !this.mrLoading) this.loadMrs(cx);
              cx.notify();
            }))
            .child(div().flex_1())
            .child(actionBtn(this.busyAction === "Fetch" ? "…" : "FETCH", (_e, cx) => this.runGitAction("Fetch", [["fetch"]], cx, "Fetch selesai."), { disabled: this.busy }))
            .child(actionBtn(this.busyAction === "Pull" ? "…" : "PULL", (_e, cx) => this.runGitAction("Pull", [["pull"]], cx, "Pull selesai."), { disabled: this.busy }))
            .child(actionBtn(this.busyAction === "Push" ? "…" : "PUSH", (_e, cx) => this.runGitAction("Push", [["push"]], cx, "Push selesai."), { primary: this.ahead > 0, disabled: this.busy }))
        )
      )
      .when(this.projects.length > 0 && !this.propFile, el =>
        el.child(h_flex().w_full().px(8).py(5).gap(4).flex_wrap().bg("#0B0B0F").border_b(1).border_color("#3F3F46")
          .child(pill("Focus", this.pickedProject === null, (_e, cx) => { this.pickedProject = null; this.refresh(cx); cx.notify(); }))
          .children(this.projects.map(([id, proj]) =>
            pill(proj.label || id, this.pickedProject === id, (_e, cx) => { this.pickedProject = id; this.refresh(cx); cx.notify(); }))))
      )
      .when(this.viewMode === "history" && !this.propFile, (el) => el.child(this.renderHistory()))
      .when(this.viewMode === "mr" && !this.propFile, (el) => el.child(this.renderMrs()))
      .when((this.viewMode === "changes" || Boolean(this.propFile)) && this.viewMode !== "mr", (el) =>
        el
          .child(
            div().flex_1().min_h(56).max_h(Math.max(90, (this.staged.length + this.unstaged.length) * 36 + 68)).relative().border_b(1).border_color("#3F3F46")
              .child(
                v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(8).gap(5)
                  .when(this.staged.length > 0, (list) =>
                    list
                      .child(
                        h_flex().w_full().items_center().gap(6).px(2)
                          .child(div().flex_1().text_size(9.5).font_bold().text_color("#A3E635").child(`STAGED (${this.staged.length})`))
                          .when(!this.propFile, (g) => g.child(actionBtn("UNSTAGE ALL", (_e, cx) => this.unstageAll(cx), { h: 18, px: 6, textSize: 8.5, disabled: this.busy })))
                      )
                      .children(this.staged.map((f) => this.renderFileRow(f)))
                  )
                  .when(this.unstaged.length > 0, (list) =>
                    list
                      .child(
                        h_flex().w_full().items_center().gap(6).px(2).when(this.staged.length > 0, (h) => h.pt(6))
                          .child(div().flex_1().text_size(9.5).font_bold().text_color("#FACC15").child(`CHANGES (${this.unstaged.length})`))
                          .when(!this.propFile, (g) => g.child(actionBtn("STAGE ALL", (_e, cx) => this.stageAll(cx), { h: 18, px: 6, textSize: 8.5, primary: true, disabled: this.busy })))
                      )
                      .children(this.unstaged.map((f) => this.renderFileRow(f)))
                  )
                  .when(!all.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder"))))
              )
              .child(Scrollbar.vertical("changes-list").absolute().inset_0())
          )
          .when(this.limited, e => e.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
          .child(
            div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
              .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
                .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
                  (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, size))).size_full())))
              .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
              .when(!this.open && all.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes")))
          )
      )
      .when(Boolean(this.note), (e) =>
        e.child(
          div().px(10).py(5).bg(this.noteIsError ? "#3B0D0D" : "#1A2E05")
            .border_t(1).border_color(this.noteIsError ? "#EF4444" : "#A3E635")
            .text_size(10.5).text_color(this.noteIsError ? "#FCA5A5" : "#A3E635")
            .child(this.note)
        )
      )
      .when(!this.propFile && this.viewMode === "changes", (el) =>
        el.child(
          h_flex().flex_none().p(8).gap(6).bg("#0B0B0F").border_t(1).border_color("#3F3F46")
            .child(
              div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center()
                .bg("#14141A").border_2().border_color(this.typing ? "#A3E635" : "#3F3F46")
                .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .child(Input.new(this.input).h_full().text_size(12).text_color("#FAFAFA"))
            )
            .child(actionBtn(commitLabel, (_e, cx) => this.commit(cx), { h: 32, px: 12, textSize: 10, primary: commitEnabled, disabled: !commitEnabled }))
        )
      );
  }
}
