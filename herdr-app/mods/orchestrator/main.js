import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  closeOverlay,
  exec,
  hc,
  notify,
  props,
  readTextFile,
  run,
  spaces,
  terminals,
  theme,
  window,
  writeTextFile,
} from "herdr";
import {
  PROJECT_ROLE_ORDER,
  ROLE_ORDER,
  buildLaunchArgv,
  buildRolePrompt,
  canAutoResume,
  canStopWorker,
  emptyProjectState,
  extractLegacyState,
  lifecycleFor,
  normalizeConfig,
  normalizeState,
  parseMachine,
  slugifyProjectId,
  transitionTask,
  worstStatus,
} from "./model.mjs";

const CONFIG_FILE = `${appHome()}/orchestration.json`;
const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;
const WORKER_ROLES = ["developer", "reviewer", "tester"];

function palette() {
  const t = theme() ?? {};
  return {
    bg: t.surface ?? t.background ?? "#111827",
    raised: t.raised ?? t.hover ?? "#1f2937",
    hover: t.hover ?? "#273244",
    selected: t.selected ?? "#2b3a55",
    border: t.border ?? "#334155",
    fg: t.foreground ?? "#f1f5f9",
    muted: t.muted ?? "#94a3b8",
    dim: t.dim ?? "#64748b",
    accent: t.accent ?? "#38bdf8",
    accentFg: t.accent_foreground ?? "#0f172a",
    solid: t.solid ?? t.accent ?? "#e2e8f0",
    solidFg: t.solid_foreground ?? "#0f172a",
    working: t.working ?? "#22c55e",
    blocked: t.blocked ?? "#ef4444",
    done: t.done ?? "#38bdf8",
    idle: t.idle ?? "#94a3b8",
    unknown: t.unknown ?? "#f59e0b",
  };
}

function statusColor(status, c) {
  return {
    working: c.working,
    starting: c.accent,
    blocked: c.blocked,
    error: c.blocked,
    unknown: c.unknown,
    done: c.done,
    idle: c.idle,
    stopped: c.dim,
  }[status] ?? c.dim;
}

function statusText(status) {
  return (status ?? "stopped").toUpperCase();
}

function spawnedAddress(result) {
  try {
    return JSON.parse(result.stdout)?.address ?? null;
  } catch {
    return null;
  }
}

function roleIndent(role) {
  if (role === "master") return 0;
  if (role === "project-lead") return 14;
  return 28;
}

function rolePrefix(role) {
  if (role === "master") return "";
  if (role === "project-lead") return "└ ";
  return "├ ";
}

function pillButton(label, action, opts = {}) {
  const c = palette();
  const enabled = opts.enabled !== false;
  const primary = Boolean(opts.primary);
  const danger = Boolean(opts.danger);
  const bg = !enabled
    ? c.raised
    : primary
      ? c.solid
      : danger
        ? c.blocked
        : c.hover;
  const fg = !enabled
    ? c.dim
    : primary
      ? c.solidFg
      : danger
        ? "#ffffff"
        : c.fg;

  return h_flex()
    .h(24)
    .px(8)
    .rounded(5)
    .items_center()
    .justify_center()
    .bg(bg)
    .text_color(fg)
    .text_size(11)
    .font_medium()
    .border_1()
    .border_color(enabled ? (primary ? c.solid : danger ? c.blocked : c.border) : c.border)
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.9)).on_click(action))
    .child(label);
}

function statusPill(status, c) {
  const color = statusColor(status, c);
  return h_flex()
    .h(20)
    .px(6)
    .rounded(4)
    .gap(5)
    .items_center()
    .bg(c.raised)
    .border_1()
    .border_color(c.border)
    .child(div().w(6).h(6).rounded(99).bg(color))
    .child(div().text_size(10).font_medium().text_color(c.fg).child(statusText(status)));
}

export default class Orchestrator extends View {
  init(_props, cx) {
    this.config = normalizeConfig({});
    this.state = normalizeState({});
    this.rawConfig = null;
    this.rawState = null;
    this.tab = "monitor"; // "monitor" | "config" | "tasks"
    this.selectedProjectId = null;
    this.collapsedProjects = new Set();
    this.reconciling = false;
    this.startingProjects = new Set();
    this.leadSpawning = new Set();
    this.taskRole = "developer";

    // Inputs for visual configuration & task creation
    this.projectLabelInput = InputState.new({ placeholder: "Nama project (mis. web-app)" });
    this.projectFolderInput = InputState.new({ placeholder: "Path folder (mis. C:\\laragon\\www\\web-app)" });
    this.taskIdInput = InputState.new({ placeholder: "Task ID (mis. DA-001)" });
    this.taskPromptInput = InputState.new({ placeholder: "Instruksi task singkat..." });

    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.loadAll();
      cx.notify();
    });

    cx.timer.every(2000, (cx) => {
      if (window()?.visible === false) return;
      this.reconcile().finally(() => cx.notify());
    });
  }

  close() {
    this.projectLabelInput?.release?.();
    this.projectFolderInput?.release?.();
    this.taskIdInput?.release?.();
    this.taskPromptInput?.release?.();
  }

  async loadAll() {
    const [rawCfg, rawSt] = await Promise.all([
      readTextFile(CONFIG_FILE).catch(() => null),
      readTextFile(STATE_FILE).catch(() => null),
    ]);
    this.rawConfig = rawCfg;
    this.rawState = rawSt;

    let parsedCfg = {};
    try {
      parsedCfg = rawCfg ? JSON.parse(rawCfg) : {};
    } catch {
      notify({
        title: "ORCHESTRATOR CONFIG ERROR",
        body: "orchestration.json tidak valid. Memakai default sementara.",
        level: "error",
      });
    }

    let parsedSt = null;
    try {
      parsedSt = rawSt ? JSON.parse(rawSt) : null;
    } catch {
      parsedSt = null;
    }

    this.config = normalizeConfig(parsedCfg);
    this.state = normalizeState(parsedSt ?? extractLegacyState(parsedCfg));

    const ids = Object.keys(this.config.projects);
    if (!this.selectedProjectId || !this.config.projects[this.selectedProjectId]) {
      this.selectedProjectId = ids[0] ?? null;
    }

    // One-time clean migration if legacy runtimeState existed inside orchestration.json
    const hadLegacy = Object.values(parsedCfg?.projects ?? {}).some((p) => p?.runtimeState);
    if (hadLegacy) {
      await this.saveState();
      await this.saveConfig();
    }
  }

  async saveConfig() {
    const next = JSON.stringify(this.config, null, 2) + "\n";
    await writeTextFile(CONFIG_FILE, next, this.rawConfig);
    this.rawConfig = next;
  }

  async saveState() {
    const next = JSON.stringify(this.state, null, 2) + "\n";
    await writeTextFile(STATE_FILE, next, this.rawState);
    this.rawState = next;
  }

  projectState(id) {
    if (!this.state.projects[id]) {
      this.state.projects[id] = emptyProjectState();
    }
    return this.state.projects[id];
  }

  projectEntries() {
    return Object.entries(this.config?.projects ?? {});
  }

  roleMeta(role) {
    return this.config?.roles?.[role] ?? { label: role, short: role, template: `role-${role}` };
  }

  projectAgents(id, project) {
    const ps = this.projectState(id);
    return agents().filter((agent) =>
      (ps.space_id && agent.space === ps.space_id)
      || agent.space_name === project.label
      || agent.space_name === id
    );
  }

  roleAgent(id, project, role) {
    const ps = this.projectState(id);
    const savedAddress = ps.agents?.[role]?.address;
    const known = savedAddress && agents().find((agent) => agent.address === savedAddress);
    if (known) return known;

    const liveTerminal = savedAddress && terminals().find(
      (t) => t.address === savedAddress && t.state === "live"
    );
    const namedTerminal = terminals().find((t) => {
      if (t.state !== "live") return false;
      const prefix = role === "project-lead" ? `${id}-project-lead` : `${id}-${role}-`;
      return t.name?.startsWith(prefix);
    });
    const resolved = liveTerminal ?? namedTerminal;
    if (resolved) {
      return {
        address: resolved.address,
        status: resolved.status?.state ?? "working",
        space: resolved.labels?.["herdr.space"] ?? ps.space_id ?? null,
        tab_name: this.roleMeta(role).label,
        pane_name: null,
      };
    }

    const label = this.roleMeta(role).label;
    return this.projectAgents(id, project).find(
      (agent) => agent.tab_name === label || agent.pane_name === label
    );
  }

  projectStatus(id, project) {
    const ps = this.projectState(id);
    const statuses = ROLE_ORDER.map((role) => this.roleAgent(id, project, role)?.status).filter(Boolean);
    if (statuses.length) return worstStatus(statuses);
    return ps.status ?? "stopped";
  }

  async reconcile() {
    if (!this.config || this.reconciling) return;
    this.reconciling = true;
    let stateChanged = false;
    try {
      for (const [id, project] of this.projectEntries()) {
        const ps = this.projectState(id);
        if (!ps.space_id) {
          const space = spaces().find(
            (item) => item.name === project.label && item.folder === project.folder
          );
          if (space) {
            ps.space_id = space.id;
            stateChanged = true;
          }
        }

        for (const role of ROLE_ORDER) {
          const agent = this.roleAgent(id, project, role);
          if (agent && ps.agents[role]?.address !== agent.address) {
            ps.agents[role] = {
              address: agent.address,
              machine: parseMachine(agent.space),
              persistent: lifecycleFor(role, project) === "persistent",
            };
            stateChanged = true;
          }
          const task = ps.tasks[role];
          if (!agent && task?.status === "validated") {
            ps.tasks[role] = transitionTask(task, { type: "stop" });
            stateChanged = true;
          }
        }

        const liveAgents = this.projectAgents(id, project);
        if (
          !liveAgents.length
          && ps.status === "starting"
          && Date.now() - (ps.started_at ?? Date.now()) > 12000
        ) {
          ps.status = "unknown";
          ps.completion_confidence = "unknown";
          stateChanged = true;
        }

        const master = this.roleAgent(id, project, "master");
        const lead = this.roleAgent(id, project, "project-lead");
        if (master && !lead && lifecycleFor("project-lead", project) === "persistent") {
          await this.spawnLead(id, project);
        }

        const nextStatus = liveAgents.length
          ? "running"
          : ps.status === "starting"
            ? "starting"
            : ps.status === "unknown"
              ? "unknown"
              : "stopped";
        if (ps.status !== nextStatus) {
          ps.status = nextStatus;
          stateChanged = true;
        }
      }
      if (stateChanged) await this.saveState();
    } finally {
      this.reconciling = false;
    }
  }

  async browseFolder(cx) {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
      "$d.Description = 'Pilih folder project';",
      "$d.ShowNewFolderButton = $true;",
      "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }",
    ].join(" ");
    const res = await exec("powershell.exe", ["-NoProfile", "-STA", "-Command", ps]);
    const picked = (res.stdout ?? "").trim();
    if (!picked) return;
    this.projectFolderInput.set_value(picked);
    const currentLabel = (this.projectLabelInput.value?.() ?? "").trim();
    if (!currentLabel) {
      const parts = picked.split(/[\\/]/).filter(Boolean);
      const baseName = parts[parts.length - 1] ?? "";
      if (baseName) this.projectLabelInput.set_value(baseName);
    }
    cx?.notify?.();
  }

  async addProject() {
    const label = (this.projectLabelInput.value?.() ?? "").trim();
    const folder = (this.projectFolderInput.value?.() ?? "").trim();
    if (!label || !folder) {
      notify({ title: "DATA BELUM LENGKAP", body: "Isi nama project dan path folder.", level: "warning" });
      return;
    }
    const id = slugifyProjectId(label);
    if (!id) return;
    if (this.config.projects[id]) {
      notify({ title: "PROJECT SUDAH ADA", body: id, level: "warning" });
      return;
    }
    this.config.projects[id] = {
      label,
      folder,
      machine: null,
      lifecycle: { project_lead: "persistent" },
      assignments: { ...this.config.defaultAssignments },
    };
    this.state.projects[id] = emptyProjectState();
    this.selectedProjectId = id;
    this.projectLabelInput.set_value("");
    this.projectFolderInput.set_value("");
    await this.saveConfig();
    await this.saveState();
    notify({ title: "PROJECT DITAMBAHKAN", body: `${label} (default: Antigravity)`, level: "success" });
  }

  async removeProject(id) {
    const label = this.config.projects[id]?.label ?? id;
    delete this.config.projects[id];
    delete this.state.projects[id];
    const remaining = Object.keys(this.config.projects);
    this.selectedProjectId = remaining[0] ?? null;
    await this.saveConfig();
    await this.saveState();
    notify({ title: "PROJECT DIHAPUS", body: label, level: "info" });
  }

  async setAssignment(projectId, role, runtimeId) {
    const project = this.config.projects[projectId];
    if (!project || !this.config.runtimes[runtimeId]) return;
    project.assignments[role] = runtimeId;
    await this.saveConfig();
  }

  async setProfile(projectId, role, patch) {
    const project = this.config.projects[projectId];
    if (!project) return;
    project.profiles = project.profiles ?? {};
    const prev = project.profiles[role] ?? { model: "", thinking: "" };
    project.profiles[role] = { ...prev, ...patch };
    await this.saveConfig();
  }

  async toggleProjectEnabled(projectId) {
    const project = this.config.projects[projectId];
    if (!project) return;
    project.enabled = project.enabled === false;
    await this.saveConfig();
    notify({
      title: project.enabled ? "PROJECT ON" : "PROJECT OFF",
      body: `${project.label} ${project.enabled ? "diaktifkan (auto-spawn Lead aktif)" : "dinonaktifkan (auto-spawn dihentikan)"}`,
      level: "info",
    });
  }

  async toggleLeadLifecycle(projectId) {
    const project = this.config.projects[projectId];
    if (!project) return;
    project.lifecycle.project_lead =
      project.lifecycle.project_lead === "persistent" ? "task" : "persistent";
    await this.saveConfig();
  }

  async togglePolicy(key) {
    this.config.policies[key] = !this.config.policies[key];
    await this.saveConfig();
  }

  async startProject(id, project) {
    const ps = this.projectState(id);
    if (this.startingProjects.has(id) || ps.status === "starting") {
      notify({ title: "MASTER START IN PROGRESS", body: project.label, level: "info" });
      return;
    }
    if (this.roleAgent(id, project, "master")) {
      notify({ title: "MASTER ALREADY RUNNING", body: project.label, level: "info" });
      return;
    }
    const runtimeId = project.assignments?.master ?? "antigravity";
    const runtime = this.config.runtimes[runtimeId];
    if (!runtime) {
      notify({ title: "RUNTIME NOT FOUND", body: runtimeId, level: "error" });
      return;
    }
    this.startingProjects.add(id);
    ps.status = "starting";
    ps.completion_confidence = "high";
    ps.started_at = Date.now();
    await this.saveState();
    const prompt = buildRolePrompt("master", project, null, this.roleMeta("master"));
    run("space.new", {
      name: project.label,
      folder: project.folder,
      tab: this.roleMeta("master").label,
      argv: buildLaunchArgv(runtime, prompt),
      focus: false,
    });
    this.startingProjects.delete(id);
    notify({ title: "MASTER STARTED", body: `${project.label} / ${runtime.label}`, level: "success" });
  }

  async spawnLead(id, project) {
    if (this.leadSpawning.has(id)) return;
    this.leadSpawning.add(id);
    try {
      const master = this.roleAgent(id, project, "master");
      if (!master || this.roleAgent(id, project, "project-lead")) return;
      const runtimeId = project.assignments?.["project-lead"] ?? "antigravity";
      const runtime = this.config.runtimes[runtimeId];
      if (!runtime) return;

      const labels = terminals().find((t) => t.address === master.address)?.labels ?? {};
      const result = await hc([
        "run", "--bg", "--json", "--outlive-parent", "--parent", master.address,
        "--name", `${id}-project-lead`, "--cwd", project.folder,
        ...(labels["herdr.space"] ? ["--label", `herdr.space=${labels["herdr.space"]}`] : []),
        ...(labels["herdr.tab"] ? ["--label", `herdr.tab=${labels["herdr.tab"]}`] : []),
        "--",
        ...buildLaunchArgv(
          runtime,
          buildRolePrompt("project-lead", project, null, this.roleMeta("project-lead"))
        ),
      ]);
      if (result.code !== 0) {
        notify({ title: "PROJECT LEAD FAILED", body: result.stderr || result.stdout, level: "error" });
        return;
      }
      const address = spawnedAddress(result);
      if (address) {
        const ps = this.projectState(id);
        ps.agents["project-lead"] = { address, machine: parseMachine(master.space), persistent: true };
        await this.saveState();
      }
      notify({ title: "PROJECT LEAD STARTED", body: `${project.label} / ${runtime.label}`, level: "success" });
    } finally {
      this.leadSpawning.delete(id);
    }
  }

  async planTask(projectId) {
    const project = this.config.projects[projectId];
    if (!project) return;
    const taskId = (this.taskIdInput.value?.() ?? "").trim() || `T-${Date.now().toString().slice(-4)}`;
    const prompt = (this.taskPromptInput.value?.() ?? "").trim();
    if (!prompt) {
      notify({ title: "PROMPT KOSONG", body: "Tulis instruksi task terlebih dahulu.", level: "warning" });
      return;
    }
    const ps = this.projectState(projectId);
    ps.tasks[this.taskRole] = transitionTask({}, { type: "plan", task_id: taskId, prompt });
    this.taskIdInput.set_value("");
    this.taskPromptInput.set_value("");
    await this.saveState();
    notify({ title: "TASK PLANNED", body: `${project.label} / ${this.roleMeta(this.taskRole).short}: ${taskId}`, level: "success" });
  }

  async dispatchWorker(id, project, role) {
    const ps = this.projectState(id);
    const task = ps.tasks[role];
    if (!task || task.status !== "planned") {
      notify({ title: "DISPATCH BLOCKED", body: "Worker hanya dapat dibuat untuk task planned.", level: "warning" });
      return;
    }
    const lead = this.roleAgent(id, project, "project-lead");
    const runtimeId = project.assignments?.[role] ?? "antigravity";
    const runtime = this.config.runtimes[runtimeId];
    if (!lead || !runtime) {
      notify({ title: "DISPATCH BLOCKED", body: "Project Lead atau runtime belum tersedia.", level: "warning" });
      return;
    }
    const labels = terminals().find((t) => t.address === lead.address)?.labels ?? {};
    const result = await hc([
      "run", "--bg", "--json", "--parent", lead.address,
      "--name", `${id}-${role}-${task.task_id ?? "task"}`, "--cwd", project.folder,
      ...(labels["herdr.space"] ? ["--label", `herdr.space=${labels["herdr.space"]}`] : []),
      ...(labels["herdr.tab"] ? ["--label", `herdr.tab=${labels["herdr.tab"]}`] : []),
      "--",
      ...buildLaunchArgv(
        runtime,
        buildRolePrompt(role, project, task, this.roleMeta(role))
      ),
    ]);
    if (result.code !== 0) {
      notify({ title: "DISPATCH FAILED", body: result.stderr || result.stdout, level: "error" });
      return;
    }
    const address = spawnedAddress(result);
    ps.tasks[role] = transitionTask(task, { type: "dispatch", agent: address ?? "unknown" });
    ps.agents[role] = { address: address ?? "unknown", machine: parseMachine(lead.space), persistent: false };
    await this.saveState();
    notify({ title: "WORKER DISPATCHED", body: `${project.label} / ${this.roleMeta(role).short}`, level: "success" });
  }

  async markReported(id, role) {
    const ps = this.projectState(id);
    const task = ps.tasks[role];
    if (!task) return;
    try {
      ps.tasks[role] = transitionTask(task, { type: "report" });
      await this.saveState();
    } catch (err) {
      notify({ title: "TRANSITION BLOCKED", body: err.message, level: "warning" });
    }
  }

  async validateWorker(id, project, role) {
    const ps = this.projectState(id);
    const task = ps.tasks[role];
    if (!task) return;
    try {
      ps.tasks[role] = transitionTask(task, { type: "validate", actorRole: "project-lead", confidence: "high" });
      await this.saveState();
      if (this.config.policies.stopWorkersAfterValidation) {
        const agent = this.roleAgent(id, project, role);
        if (agent) run("terminal.kill", { terminal: agent.address });
      }
      notify({ title: "WORKER VALIDATED", body: `${project.label} / ${this.roleMeta(role).short}`, level: "success" });
    } catch (error) {
      notify({ title: "VALIDATION BLOCKED", body: error.message, level: "warning" });
    }
  }

  stopAgent(id, project, role) {
    const agent = this.roleAgent(id, project, role);
    if (!agent) return;
    if (!["master", "project-lead"].includes(role)) {
      const task = this.projectState(id).tasks[role];
      if (!canStopWorker(task)) {
        notify({ title: "STOP BLOCKED", body: "Worker hanya bisa dihentikan setelah validasi Lead.", level: "warning" });
        return;
      }
    }
    run("terminal.kill", { terminal: agent.address });
    notify({ title: "STOP REQUESTED", body: `${project.label} / ${this.roleMeta(role).short}`, level: "info" });
  }

  focusProject(id, project) {
    const ps = this.projectState(id);
    const space = spaces().find(
      (item) => item.id === ps.space_id || (item.name === project.label && item.folder === project.folder)
    );
    if (!space) {
      notify({ title: "SPACE NOT FOUND", body: project.label, level: "warning" });
      return;
    }
    run("space.select", { id: space.id });
  }

  resumeAgent(id, project, role) {
    const agent = this.roleAgent(id, project, role);
    if (agent) {
      run("agent.focus", { terminal: agent.address });
      return;
    }
    const ps = this.projectState(id);
    const task = ps.tasks[role];
    if (role === "master" && !task && ps.status === "stopped") return this.startProject(id, project);
    if (role === "project-lead" && !task && lifecycleFor(role, project) === "persistent") {
      return this.spawnLead(id, project);
    }
    notify({
      title: "RECONCILIATION REQUIRED",
      body: `${project.label} / ${this.roleMeta(role).short} tidak ditemukan. Tidak ada rerun otomatis${canAutoResume(task) ? "." : "."}`,
      level: "warning",
    });
  }

  peekAgent(id, project, role) {
    const agent = this.roleAgent(id, project, role);
    if (agent) run("terminal.peek", { terminal: agent.address });
  }

  renderTabBar(c) {
    const tabs = [
      ["monitor", "Monitor"],
      ["config", "Config"],
    ];
    return h_flex()
      .w_full()
      .gap(4)
      .p(3)
      .rounded(6)
      .bg(c.raised)
      .border_1()
      .border_color(c.border)
      .children(
        tabs.map(([id, label]) =>
          h_flex()
            .flex_1()
            .h(24)
            .rounded(4)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .when(this.tab === id, (el) => el.bg(c.selected))
            .text_size(11)
            .font_medium()
            .text_color(this.tab === id ? c.fg : c.muted)
            .on_click(() => { this.tab = id; })
            .child(label)
        )
      );
  }

  renderRoleRow(id, project, role, c) {
    const agent = this.roleAgent(id, project, role);
    const ps = this.projectState(id);
    const meta = this.roleMeta(role);
    const lifecycle = lifecycleFor(role, project);
    const status = agent?.status ?? (role === "master" ? ps.status : "stopped") ?? "stopped";
    const runtimeId = project.assignments?.[role] ?? "antigravity";
    const runtime = this.config.runtimes[runtimeId];
    const isWorker = WORKER_ROLES.includes(role);
    const task = ps.tasks?.[role];
    const canStop = !isWorker || canStopWorker(task);

    return h_flex()
      .w_full()
      .min_h(34)
      .pl(8 + roleIndent(role))
      .pr(8)
      .py(4)
      .gap(6)
      .items_center()
      .rounded(5)
      .bg(agent ? c.selected : c.bg)
      .hover((s) => s.bg(c.hover))
      .child(div().w(7).h(7).rounded(99).bg(statusColor(status, c)))
      .child(
        div()
          .w(role === "master" ? 110 : role === "project-lead" ? 96 : 82)
          .text_size(12)
          .font_medium()
          .text_color(c.fg)
          .truncate()
          .child(`${rolePrefix(role)}${meta.short ?? meta.label}`)
      )
      .child(
        h_flex()
          .px(5)
          .h(18)
          .rounded(4)
          .items_center()
          .bg(c.raised)
          .text_size(10)
          .text_color(c.muted)
          .child(runtime?.label ?? runtimeId)
      )
      .child(div().flex_1())
      .child(
        div()
          .text_size(9)
          .text_color(lifecycle === "persistent" ? c.accent : c.dim)
          .child(lifecycle === "persistent" ? "PERSIST" : "TASK")
      )
      .when(Boolean(agent), (el) =>
        el.child(pillButton("Intip", () => this.peekAgent(id, project, role)))
      )
      .when(isWorker && task?.status === "planned", (el) =>
        el.child(pillButton("Dispatch", () => this.dispatchWorker(id, project, role), { primary: true }))
      )
      .when(isWorker && task?.status === "reported", (el) =>
        el.child(pillButton("Validate", () => this.validateWorker(id, project, role), { primary: true }))
      )
      .when(!isWorker || !agent, (el) =>
        el.child(
          pillButton(
            agent ? "Focus" : "Start",
            () => this.resumeAgent(id, project, role),
            { enabled: !isWorker || Boolean(agent), primary: role === "master" && !agent }
          )
        )
      )
      .when(Boolean(agent), (el) =>
        el.child(pillButton("Stop", () => this.stopAgent(id, project, role), { enabled: canStop, danger: canStop }))
      );
  }

  globalMasterAgent() {
    const savedAddr = this.state?.master?.address;
    const byLive = savedAddr && agents().find((a) => a.address === savedAddr);
    if (byLive) return byLive;
    const term = terminals().find(
      (t) =>
        t.state === "live"
        && ((savedAddr && t.address === savedAddr)
          || t.name === "yuna"
          || t.name === "master-orchestrator"
          || t.title === "Yuna"
          || t.title === "Master Orchestrator")
    );
    if (term) {
      const s = typeof term.status === "string" ? term.status : term.status?.state;
      return {
        address: term.address,
        status: s || this.state?.master?.status || "idle",
      };
    }
    return agents().find(
      (a) => a.tab_name === "Yuna" || a.tab_name === "Master Orchestrator"
    ) ?? null;
  }

  startGlobalYuna() {
    const active = this.globalMasterAgent();
    if (active) {
      run("agent.focus", { terminal: active.address });
      return;
    }
    const masterCfg = this.config.master ?? {};
    const runtimeId = masterCfg.runtime ?? "antigravity";
    const runtime = this.config.runtimes?.[runtimeId];
    if (!runtime) {
      notify({ title: "RUNTIME NOT FOUND", body: runtimeId, level: "error" });
      return;
    }
    const prompt = buildRolePrompt("master", null, null, this.roleMeta("master"), this.config.projects);
    run("space.new", {
      name: "Yuna",
      folder: masterCfg.folder || "C:\\Users\\Ardiansyah\\yuna-workspace",
      tab: "Yuna",
      argv: buildLaunchArgv(runtime, prompt, masterCfg.profile),
      focus: true,
    });
    notify({ title: "YUNA STARTED", body: runtime.label, level: "success" });
  }

  renderGlobalMasterCard(c) {
    const masterAgent = this.globalMasterAgent();
    const status = masterAgent?.status ?? this.state?.master?.status ?? "stopped";
    const runtimeId = this.config.master?.runtime ?? "antigravity";
    const runtime = this.config.runtimes?.[runtimeId];

    return v_flex()
      .w_full()
      .p(10)
      .gap(6)
      .rounded(0)
      .bg(c.raised)
      .border_2()
      .border_color(masterAgent ? c.accent : c.border)
      .child(
        h_flex()
          .w_full()
          .items_center()
          .gap(8)
          .child(div().w(8).h(8).bg(statusColor(status, c)))
          .child(div().flex_1().text_size(13).font_medium().text_color(c.fg).child("Yuna · Project Coordinator"))
          .child(statusPill(status, c))
          .child(
            pillButton(
              masterAgent ? "Focus" : "Start",
              () => this.startGlobalYuna(),
              { primary: true }
            )
          )
      )
      .child(
        div()
          .text_size(10)
          .text_color(c.dim)
          .child(`${this.config.master?.folder || "C:\\Users\\Ardiansyah\\yuna-workspace"} · ${runtime?.label ?? runtimeId} · Global`)
      );
  }

  renderProjectCard(id, project, c) {
    const isOff = project.enabled === false;
    const collapsed = this.collapsedProjects.has(id);
    const activeCount = PROJECT_ROLE_ORDER.filter((r) => Boolean(this.roleAgent(id, project, r))).length;
    const lead = this.roleAgent(id, project, "project-lead");
    const status = isOff ? "stopped" : (lead?.status ?? this.projectState(id)?.status ?? "stopped");

    return v_flex()
      .w_full()
      .rounded(0)
      .bg(c.raised)
      .border_1()
      .border_color(this.selectedProjectId === id ? c.accent : c.border)
      .overflow_hidden()
      .child(
        h_flex()
          .w_full()
          .px(10)
          .py(8)
          .gap(8)
          .items_center()
          .cursor_pointer()
          .on_click(() => {
            this.selectedProjectId = id;
            if (collapsed) this.collapsedProjects.delete(id);
            else this.collapsedProjects.add(id);
          })
          .child(div().text_size(11).text_color(c.muted).child(collapsed ? "▸" : "▾"))
          .child(div().flex_1().text_size(13).font_medium().text_color(isOff ? c.dim : c.fg).truncate().child(project.label))
          .when(isOff, (el) => el.child(statusPill("OFF", c)))
          .when(!isOff, (el) => el.child(statusPill(status, c)))
          .child(pillButton("Space", () => this.focusProject(id, project)))
      )
      .when(!collapsed, (el) =>
        el.child(
          v_flex()
            .w_full()
            .px(8)
            .pb(8)
            .gap(4)
            .child(
              div()
                .px(4)
                .text_size(10)
                .text_color(c.dim)
                .truncate()
                .child(`${project.folder} · ${activeCount}/4 active`)
            )
            .children(PROJECT_ROLE_ORDER.map((role) => this.renderRoleRow(id, project, role, c)))
        )
      );
  }

  renderMonitorView(c) {
    const entries = this.projectEntries();
    return v_flex()
      .w_full()
      .gap(8)
      .child(this.renderGlobalMasterCard(c))
      .when(!entries.length, (el) =>
        el.child(
          v_flex()
            .p(16)
            .gap(8)
            .items_center()
            .bg(c.raised)
            .border_1()
            .border_color(c.border)
            .child(div().text_size(12).text_color(c.muted).child("Belum ada project."))
            .child(pillButton("+ Tambah Project", () => { this.tab = "config"; }, { primary: true }))
        )
      )
      .children(entries.map(([id, project]) => this.renderProjectCard(id, project, c)));
  }

  renderConfigView(c) {
    const runtimeIds = Object.keys(this.config.runtimes);
    const projectId = this.selectedProjectId;
    const project = projectId ? this.config.projects[projectId] : null;

    return v_flex()
      .w_full()
      .gap(10)
      .child(
        v_flex()
          .w_full()
          .p(10)
          .gap(6)
          .rounded(8)
          .bg(c.raised)
          .border_1()
          .border_color(c.border)
          .child(div().text_size(11).font_medium().text_color(c.fg).child("Tambah Project Baru"))
          .child(Input.new(this.projectLabelInput))
          .child(
            h_flex()
              .w_full()
              .gap(6)
              .items_center()
              .child(div().flex_1().child(Input.new(this.projectFolderInput)))
              .child(pillButton("Browse...", (_e, cx) => this.browseFolder(cx)))
          )
          .child(
            h_flex()
              .w_full()
              .justify_end()
              .child(pillButton("+ Add Project", () => this.addProject(), { primary: true }))
          )
      )
      .when(Boolean(project), (el) =>
        el.child(
          v_flex()
            .w_full()
            .p(10)
            .gap(8)
            .rounded(8)
            .bg(c.raised)
            .border_1()
            .border_color(c.border)
            .child(
              h_flex()
                .w_full()
                .gap(4)
                .flex_wrap()
                .children(
                  Object.keys(this.config.projects ?? {}).map((pid) =>
                    pillButton(pid, () => { this.selectedProjectId = pid; }, { primary: pid === projectId })
                  )
                )
            )
            .child(
              h_flex()
                .w_full()
                .items_center()
                .child(div().flex_1().text_size(12).font_medium().text_color(c.fg).child(`Runtime & Model · ${project.label}`))
                .child(
                  pillButton(
                    project.enabled === false ? "OFF" : "ON",
                    () => this.toggleProjectEnabled(projectId),
                    { primary: project.enabled !== false }
                  )
                )
                .child(pillButton("Hapus", () => this.removeProject(projectId), { danger: true }))
            )
            .child(
              h_flex()
                .w_full()
                .items_center()
                .gap(6)
                .child(div().flex_1().text_size(11).text_color(c.muted).child("Project Lead Lifecycle"))
                .child(
                  pillButton(
                    project.lifecycle.project_lead.toUpperCase(),
                    () => this.toggleLeadLifecycle(projectId),
                    { primary: project.lifecycle.project_lead === "persistent" }
                  )
                )
            )
            .children(
              ROLE_ORDER.filter((r) => r !== "master").map((role) => {
                const profile = project.profiles?.[role] ?? { model: "", thinking: "" };
                const thinkingOpts = [["", "AUTO"], ["low", "LOW"], ["medium", "MED"], ["high", "HIGH"], ["xhigh", "XHIGH"]];
                const modelOpts = [
                  ["", "AUTO"],
                  ["gemini-4-neon-high", "Neon-H"],
                  ["gemini-4-carbon-high", "Carbon-H"],
                  ["gemini-helium-medium", "Helium-M"],
                  ["claude-sonnet-5-5-high", "Sonnet-H"],
                  ["claude-opus-5-5-high", "Opus-H"],
                ];
                return v_flex()
                  .w_full()
                  .p(6)
                  .gap(4)
                  .rounded(4)
                  .bg(c.bg)
                  .border_1()
                  .border_color(c.border)
                  .child(div().text_size(11).font_medium().text_color(c.fg).child(this.roleMeta(role).label))
                  .child(
                    h_flex()
                      .w_full()
                      .gap(4)
                      .flex_wrap()
                      .children(
                        runtimeIds.map((rid) => {
                          const active = project.assignments?.[role] === rid;
                          return pillButton(
                            this.config.runtimes[rid].label,
                            () => this.setAssignment(projectId, role, rid),
                            { primary: active }
                          );
                        })
                      )
                  )
                  .child(
                    h_flex()
                      .w_full()
                      .gap(4)
                      .items_center()
                      .flex_wrap()
                      .child(div().w(50).text_size(9).text_color(c.dim).child("MODEL"))
                      .children(
                        modelOpts.map(([val, lbl]) =>
                          pillButton(lbl, () => this.setProfile(projectId, role, { model: val }), { primary: (profile.model ?? "") === val })
                        )
                      )
                  )
                  .child(
                    h_flex()
                      .w_full()
                      .gap(4)
                      .items_center()
                      .flex_wrap()
                      .child(div().w(50).text_size(9).text_color(c.dim).child("THINK"))
                      .children(
                        thinkingOpts.map(([val, lbl]) =>
                          pillButton(lbl, () => this.setProfile(projectId, role, { thinking: val }), { primary: (profile.thinking ?? "") === val })
                        )
                      )
                  );
              })
            )
        )
      )
      .child(
        v_flex()
          .w_full()
          .p(10)
          .gap(6)
          .rounded(8)
          .bg(c.raised)
          .border_1()
          .border_color(c.border)
          .child(div().text_size(11).font_medium().text_color(c.fg).child("Policies"))
          .child(
            h_flex()
              .w_full()
              .items_center()
              .child(div().flex_1().text_size(11).text_color(c.muted).child("Stop worker setelah validasi Lead"))
              .child(
                pillButton(
                  this.config.policies.stopWorkersAfterValidation ? "ON" : "OFF",
                  () => this.togglePolicy("stopWorkersAfterValidation"),
                  { primary: this.config.policies.stopWorkersAfterValidation }
                )
              )
          )
          .child(
            h_flex()
              .w_full()
              .items_center()
              .child(div().flex_1().text_size(11).text_color(c.muted).child("Auto-rerun saat status unknown"))
              .child(
                pillButton(
                  this.config.policies.autoRerunUnknown ? "ON" : "OFF",
                  () => this.togglePolicy("autoRerunUnknown"),
                  { primary: this.config.policies.autoRerunUnknown }
                )
              )
          )
      );
  }

  renderTasksView(c) {
    const projectId = this.selectedProjectId;
    const project = projectId ? this.config.projects[projectId] : null;
    if (!project) {
      return div().text_size(12).text_color(c.muted).child("Pilih atau tambahkan project dulu.");
    }
    const ps = this.projectState(projectId);

    return v_flex()
      .w_full()
      .gap(10)
      .child(
        v_flex()
          .w_full()
          .p(10)
          .gap(6)
          .rounded(8)
          .bg(c.raised)
          .border_1()
          .border_color(c.border)
          .child(div().text_size(11).font_medium().text_color(c.fg).child(`Plan Task · ${project.label}`))
          .child(
            h_flex()
              .gap(4)
              .children(
                WORKER_ROLES.map((role) =>
                  pillButton(
                    this.roleMeta(role).short,
                    () => { this.taskRole = role; },
                    { primary: this.taskRole === role }
                  )
                )
              )
          )
          .child(Input.new(this.taskIdInput))
          .child(Input.new(this.taskPromptInput))
          .child(
            h_flex()
              .w_full()
              .justify_end()
              .child(pillButton("Plan Task", () => this.planTask(projectId), { primary: true }))
          )
      )
      .child(
        v_flex()
          .w_full()
          .gap(6)
          .children(
            WORKER_ROLES.map((role) => {
              const task = ps.tasks?.[role];
              return v_flex()
                .w_full()
                .p(8)
                .gap(4)
                .rounded(6)
                .bg(c.raised)
                .border_1()
                .border_color(c.border)
                .child(
                  h_flex()
                    .items_center()
                    .gap(6)
                    .child(div().flex_1().text_size(12).font_medium().text_color(c.fg).child(this.roleMeta(role).label))
                    .child(statusPill(task?.status ?? "idle", c))
                )
                .when(Boolean(task), (el) =>
                  el.child(
                    div().text_size(11).text_color(c.muted).child(`${task.task_id ?? "-"}: ${task.prompt || ""}`)
                  )
                )
                .when(Boolean(task), (el) =>
                  el.child(
                    h_flex()
                      .gap(6)
                      .justify_end()
                      .when(task.status === "planned", (r) =>
                        r.child(pillButton("Dispatch", () => this.dispatchWorker(projectId, project, role), { primary: true }))
                      )
                      .when(["dispatched", "working"].includes(task.status), (r) =>
                        r.child(pillButton("Mark Reported", () => this.markReported(projectId, role)))
                      )
                      .when(task.status === "reported", (r) =>
                        r.child(pillButton("Validate", () => this.validateWorker(projectId, project, role), { primary: true }))
                      )
                  )
                );
            })
          )
      );
  }

  render() {
    const c = palette();
    const overlayId = props()?.overlay ?? null;

    return v_flex()
      .w_full()
      .max_h(600)
      .p(14)
      .gap(10)
      .bg(c.bg)
      .child(
        h_flex()
          .w_full()
          .items_center()
          .gap(8)
          .child(div().flex_1().text_size(14).font_medium().text_color(c.fg).child("Herdr Orchestrator"))
          .child(
            div()
              .text_size(10)
              .text_color(c.muted)
              .child(`${this.projectEntries().length} project · ${agents().length} live`)
          )
          .child(pillButton("↻", () => this.reconcile()))
          .when(Boolean(overlayId), (el) =>
            el.child(pillButton("×", () => closeOverlay(overlayId)))
          )
      )
      .child(this.renderTabBar(c))
      .child(
        v_flex()
          .id("orch-scroll")
          .flex_1()
          .min_h(0)
          .max_h(460)
          .overflow_y_scroll()
          .gap(8)
          .child(
            this.tab === "config"
              ? this.renderConfigView(c)
              : this.renderMonitorView(c)
          )
      )
      .child(
        h_flex()
          .w_full()
          .pt(6)
          .border_t_1()
          .border_color(c.border)
          .items_center()
          .child(
            div()
              .text_size(10)
              .text_color(c.dim)
              .child(
                `Validate before stop: ${this.config.policies.stopWorkersAfterValidation ? "ON" : "OFF"} · Unknown: reconcile-first · Auto-rerun: ${this.config.policies.autoRerunUnknown ? "ON" : "OFF"}`
              )
          )
      );
  }
}
