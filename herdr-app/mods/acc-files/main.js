// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, appHome, checking } from "herdr";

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
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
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
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

function fileIconInfo(name, isDir, open) {
  const lower = (name ?? "").toLowerCase();
  if (isDir) {
    let color = open ? "#A3E635" : "#FACC15";
    if (lower === "tests" || lower === "test" || lower === "__tests__") color = "#22D3EE";
    else if (lower === "docs" || lower === "doc") color = "#C084FC";
    else if (lower === "node_modules" || lower === "vendor" || lower === "cache") color = "#71717A";
    else if (lower.startsWith(".")) color = "#94A3B8";
    return { icon: "mods/acc-files/folder.svg", color };
  }
  if (lower === "dockerfile" || lower.startsWith("docker-compose")) return { icon: "icons/docker.svg", color: "#38BDF8" };
  if (lower === "composer.json" || lower === "composer.lock") return { icon: "icons/composer.svg", color: "#F59E0B" };
  if (lower === "package.json" || lower === "package-lock.json") return { icon: "icons/npm.svg", color: "#EF4444" };
  if (lower === "pnpm-lock.yaml") return { icon: "icons/pnpm.svg", color: "#F59E0B" };
  if (lower === "yarn.lock") return { icon: "icons/yarn.svg", color: "#38BDF8" };
  if (lower.startsWith(".git")) return { icon: "icons/git.svg", color: "#F97316" };
  if (lower.startsWith(".env")) return { icon: "mods/acc-files/file.svg", color: "#FACC15" };
  if (lower.startsWith("vite.config")) return { icon: "icons/vite.svg", color: "#C084FC" };
  if (lower.endsWith(".md") || lower.endsWith(".txt")) return { icon: "mods/acc-files/file.svg", color: "#22D3EE" };
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  const map = {
    php: ["icons/php.svg", "#818CF8"],
    js: ["icons/node.svg", "#FACC15"],
    mjs: ["icons/node.svg", "#FACC15"],
    cjs: ["icons/node.svg", "#FACC15"],
    jsx: ["icons/node.svg", "#38BDF8"],
    ts: ["icons/tsc.svg", "#38BDF8"],
    tsx: ["icons/tsc.svg", "#38BDF8"],
    mts: ["icons/tsc.svg", "#38BDF8"],
    py: ["icons/python.svg", "#38BDF8"],
    go: ["icons/go.svg", "#22D3EE"],
    rs: ["icons/cargo.svg", "#F97316"],
    sql: ["icons/sqlite3.svg", "#22D3EE"],
    sh: ["icons/shell.svg", "#A3E635"],
    ps1: ["icons/shell.svg", "#38BDF8"],
    bat: ["icons/shell.svg", "#A3E635"],
    json: ["mods/acc-files/file.svg", "#FACC15"],
    jsonc: ["mods/acc-files/file.svg", "#FACC15"],
    css: ["mods/acc-files/file.svg", "#38BDF8"],
    scss: ["mods/acc-files/file.svg", "#C084FC"],
    html: ["mods/acc-files/file.svg", "#F97316"],
    svg: ["mods/acc-files/file.svg", "#A3E635"],
    png: ["mods/acc-files/file.svg", "#C084FC"],
    jpg: ["mods/acc-files/file.svg", "#C084FC"],
    yaml: ["mods/acc-files/file.svg", "#F97316"],
    yml: ["mods/acc-files/file.svg", "#F97316"],
    toml: ["icons/cargo.svg", "#F97316"],
    dart: ["icons/dart.svg", "#38BDF8"],
    rb: ["icons/ruby.svg", "#EF4444"],
    java: ["icons/java.svg", "#F97316"],
    kt: ["icons/kotlin.svg", "#C084FC"],
    lua: ["icons/lua.svg", "#38BDF8"],
    zig: ["icons/zig.svg", "#F59E0B"],
    prisma: ["icons/prisma.svg", "#22D3EE"],
    vue: ["mods/acc-files/file.svg", "#A3E635"],
    svelte: ["mods/acc-files/file.svg", "#F97316"],
    astro: ["icons/astro.svg", "#F97316"],
    htaccess: ["icons/git.svg", "#94A3B8"],
  };
  if (map[ext]) return { icon: map[ext][0], color: map[ext][1] };
  return { icon: "mods/acc-files/file.svg", color: "#94A3B8" };
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.projects = [];
    this.pickedProject = null;
    this.searchQuery = "";
    this.searchResults = [];
    this.searching = false;
    this.searchSeq = 0;
    this.searchInput = InputState.new({ placeholder: "Cari file (min 2 huruf)..." });
    this.searchInput.on("change", (_e, cx) => {
      this.searchQuery = (this.searchInput.value?.() ?? "").trim();
      this.runSearch(cx);
      cx.notify();
    });
    if (!checking()) {
      cx.spawn(async cx => {
        await this.loadProjects();
        this.refresh(cx);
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

  runSearch(cx) {
    const q = this.searchQuery.trim();
    const seq = ++this.searchSeq;
    if (q.length < 2 || !this.root) {
      this.searchResults = [];
      this.searching = false;
      return;
    }
    const root = this.root;
    const on = this.on;
    this.searching = true;
    cx.spawn(async cx => {
      try {
        if (!on && window()?.platform === "windows" && !settings()?.wsl) {
          const escRoot = root.replace(/['‘’‚‛]/g, "$&$&");
          const escQ = q.replace(/['‘’‚‛]/g, "$&$&");
          const ps = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $r='${escRoot}'; $q='${escQ}'; Get-ChildItem -LiteralPath $r -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\\(\\.git|node_modules|vendor|cache)\\\\' -and $_.FullName.Substring($r.Length) -like "*$q*" } | Select-Object -First 60 | ForEach-Object { $_.FullName.Substring($r.Length).TrimStart('\\') -replace '\\\\','/' }`;
          const res = await exec("powershell", ["-NoProfile", "-Command", ps], { on });
          if (seq !== this.searchSeq) return;
          this.searchResults = (res.stdout ?? "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        } else {
          const res = await exec("sh", ["-c", 'find "$1" -maxdepth 6 -type f ! -path "*/.git/*" ! -path "*/node_modules/*" ! -path "*/vendor/*" -iname "*$2*" | head -n 60', "search", root, q], { on });
          if (seq !== this.searchSeq) return;
          this.searchResults = (res.stdout ?? "")
            .split(/\r?\n/)
            .map(s => s.trim().replace(root, "").replace(/^\/+/, ""))
            .filter(Boolean);
        }
      } catch {
        if (seq === this.searchSeq) this.searchResults = [];
      } finally {
        if (seq === this.searchSeq) this.searching = false;
        cx.notify();
      }
    });
  }

  clearSearch(cx) {
    this.searchSeq += 1;
    this.searchQuery = "";
    this.searchResults = [];
    this.searching = false;
    this.searchInput.set_value("");
    cx?.notify?.();
  }

  effectiveLocation() {
    if (this.pickedProject) {
      const found = this.projects.find(([id]) => id === this.pickedProject);
      if (found?.[1]?.folder) {
        return { cwd: found[1].folder, on: found[1].machine ?? null, space: null };
      }
    }
    return location();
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
    if (!active || this.loading) return;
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

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = this.effectiveLocation(), next = this.effectiveKey();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      const fi = fileIconInfo(entry.name, entry.dir, open);
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(0).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/acc-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(fi.icon).size(14).flex_none().text_color(fi.color))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (this.effectiveKey() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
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
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(0).bg("#0B0B0F").border_1().border_color("#3F3F46"))
      .child(h_flex().h(42).flex_none().px(10).gap(8).items_center().bg("#0B0B0F").border_b(1).border_color("#3F3F46")
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(div().w(7).h(7).bg("#A3E635"))
        .child(div().font_bold().text_size(12).child("FILES"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(this.projects.length > 0, el =>
        el.child(h_flex().w_full().px(8).py(6).gap(4).flex_wrap().bg("#0B0B0F").border_b(1).border_color("#3F3F46")
          .child(pill("Focus", this.pickedProject === null, (_e, cx) => { this.pickedProject = null; this.clearSearch(cx); this.refresh(cx); cx.notify(); }))
          .children(this.projects.map(([id, proj]) =>
            pill(proj.label || id, this.pickedProject === id, (_e, cx) => { this.pickedProject = id; this.clearSearch(cx); this.refresh(cx); cx.notify(); })))))
      .when(!this.file, el =>
        el.child(h_flex().w_full().px(8).py(6).gap(5).items_center().bg("#0B0B0F").border_b(1).border_color("#3F3F46")
          .child(div().flex_1().bg("#14141A").border_1().border_color("#3F3F46").child(Input.new(this.searchInput)))
          .when(this.searchQuery.length > 0, el2 =>
            el2.child(h_flex().h(26).px(7).items_center().cursor_pointer().bg("#14141A").border_1().border_color("#52525B").text_size(11).font_bold().text_color("#FAFAFA").on_click((_e, cx) => this.clearSearch(cx)).child("×")))))
      .when(!this.file && this.searchQuery.length >= 2, el =>
        el.child(v_flex().id("files-search-results").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(3)
          .when(this.searching, el2 => el2.child(div().p(8).text_size(11).text_color(t.muted).child("Mencari file...")))
          .when(!this.searching && this.searchResults.length === 0, el2 => el2.child(div().p(8).text_size(11).text_color(t.dim).child(`Tidak ada hasil untuk "${this.searchQuery}".`)))
          .children(this.searchResults.map(path => {
            const base = path.split("/").pop() || path;
            const fi = fileIconInfo(base, false, false);
            return h_flex().w_full().px(8).py(5).gap(6).items_center().cursor_pointer()
              .bg("#14141A").border_1().border_color("#3F3F46")
              .hover(s => s.border_color("#A3E635").bg("#1F1F29"))
              .on_click((_e, cx) => { this.show(path, cx); cx.notify(); })
              .child(svg(fi.icon).size(13).text_color(fi.color))
              .child(div().flex_1().min_w(0).truncate().text_size(11).text_color("#FAFAFA").child(path));
          }))))
      .when(!this.file && this.searchQuery.length < 2, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
