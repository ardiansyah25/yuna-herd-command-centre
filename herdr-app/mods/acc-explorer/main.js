import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  notify,
  readTextFile,
  run,
  spaces,
  terminals,
  theme,
  window,
} from "herdr";
import {
  PROJECT_ROLE_ORDER,
  buildLaunchArgv,
  buildRolePrompt,
  lifecycleFor,
  normalizeConfig,
  normalizeState,
  worstStatus,
} from "./model.mjs";

const CONFIG_FILE = `${appHome()}/orchestration.json`;
const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;

function pal() {
  return {
    bg: "#0B0B0F",
    card: "#14141A",
    hover: "#1F1F29",
    selected: "#23291A",
    border: "#3F3F46",
    borderStrong: "#52525B",
    fg: "#FAFAFA",
    muted: "#A1A1AA",
    dim: "#71717A",
    accent: "#A3E635",
    solid: "#A3E635",
    solidFg: "#09090B",
    working: "#A3E635",
    blocked: "#EF4444",
    done: "#22D3EE",
    idle: "#FACC15",
    unknown: "#F59E0B",
    offBg: "#27272A",
  };
}

function isPlainShell(term) {
  const prog = (term?.agent ?? term?.program?.name ?? term?.program?.key ?? "").toLowerCase();
  return ["powershell", "powershell.exe", "pwsh", "pwsh.exe", "cmd", "cmd.exe", "bash", "zsh", "sh", "fish", "nu"].includes(prog);
}

function normTermStatus(term, fallback = "idle") {
  if (typeof term?.status === "string" && term.status) return term.status;
  if (typeof term?.status?.state === "string" && term.status.state) return term.status.state;
  return fallback || "idle";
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

function statusLabel(status, isPersistent = false) {
  if (isPersistent && status === "done") return "Nunggu";
  return {
    working: "Kerja",
    starting: "Mulai",
    blocked: "Izin!",
    error: "Error",
    failed: "Gagal",
    unknown: "Cek!",
    done: "Selesai",
    idle: "Nunggu",
    stopped: "Nganggur",
  }[status] ?? (status || "Nganggur");
}

function roleStyle(role) {
  return {
    master: { icon: "mods/acc-explorer/icons/master.svg", color: "#A3E635", duty: "Global coordinator" },
    "project-lead": { icon: "mods/acc-explorer/icons/lead.svg", color: "#FACC15", duty: "Plan & validate" },
    developer: { icon: "mods/acc-explorer/icons/dev.svg", color: "#38BDF8", duty: "Implementasi" },
    reviewer: { icon: "mods/acc-explorer/icons/review.svg", color: "#C084FC", duty: "Code review" },
    tester: { icon: "mods/acc-explorer/icons/test.svg", color: "#22D3EE", duty: "Pengujian" },
  }[role] ?? { icon: "mods/acc-explorer/icons/dev.svg", color: "#A1A1AA", duty: "Worker" };
}

function shortModelLabel(model) {
  if (!model) return "";
  const map = {
    "gemini-4-neon-high": "neon-h",
    "gemini-4-neon-xhigh": "neon-xh",
    "gemini-4-neon-medium": "neon-m",
    "gemini-4-neon-low": "neon-l",
    "gemini-4-carbon-high": "carbon-h",
    "gemini-4-carbon-medium": "carbon-m",
    "gemini-4-carbon-low": "carbon-l",
    "gemini-helium-high": "helium-h",
    "gemini-helium-xhigh": "helium-xh",
    "gemini-helium-medium": "helium-m",
    "gemini-helium-low": "helium-l",
    "gemini-4-hydrogen-high": "hydro-h",
    "gemini-4-hydrogen-medium": "hydro-m",
    "gemini-4-hydrogen-low": "hydro-l",
    "claude-sonnet-5-5-high": "sonnet-h",
    "claude-sonnet-5-5-medium": "sonnet-m",
    "claude-opus-5-5-high": "opus-h",
    "claude-opus-5-5-medium": "opus-m",
  };
  return map[model] ?? model.slice(0, 10);
}

function profileTag(profile) {
  if (!profile) return "";
  const m = shortModelLabel(profile.model);
  const t = profile.thinking ? profile.thinking.toUpperCase() : "";
  return [m, t].filter(Boolean).join("·");
}

function runtimeIconPath(runtimeId) {
  return {
    antigravity: "icons/antigravity.svg",
    claude: "icons/claude.svg",
    codex: "icons/codex.svg",
    pi: "icons/pi.svg",
  }[runtimeId] ?? "icons/agent.svg";
}

function runtimeIcon(runtimeId, runtimeLabel, c) {
  return h_flex()
    .w(16)
    .h(16)
    .flex_none()
    .items_center()
    .justify_center()
    .bg(c.card)
    .border_1()
    .border_color(c.border)
    .tooltip(runtimeLabel ?? runtimeId)
    .child(svg(runtimeIconPath(runtimeId)).size(11).text_color(c.fg));
}

function roleIconTile(role, active, c, size = 26) {
  const st = roleStyle(role);
  if (role === "master") {
    return h_flex()
      .w(size)
      .h(size)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(0)
      .bg("#0B0B0F")
      .border_2()
      .border_color(active ? "#A3E635" : c.borderStrong)
      .overflow_hidden()
      .child(image("mods/acc-explorer/icons/yuna.jpg").size(size - 2));
  }
  return h_flex()
    .w(size)
    .h(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(0)
    .bg(active ? st.color : c.bg)
    .border_1()
    .border_color(active ? st.color : c.borderStrong)
    .text_color(active ? "#09090B" : st.color)
    .child(svg(st.icon).size(Math.round(size * 0.56)));
}

function statusBadge(status, c, isPersistent = false) {
  const effectiveStatus = isPersistent && status === "done" ? "idle" : status;
  const isOff = !effectiveStatus || effectiveStatus === "stopped";
  const isDanger = effectiveStatus === "blocked" || effectiveStatus === "error" || effectiveStatus === "failed";
  const col = statusColor(effectiveStatus, c);
  return h_flex()
    .h(18)
    .px(5)
    .rounded(0)
    .items_center()
    .bg(isOff ? c.offBg : col)
    .border_1()
    .border_color(isOff ? c.borderStrong : "#09090B")
    .text_size(9)
    .font_bold()
    .text_color(isOff ? c.muted : isDanger ? "#FFFFFF" : "#09090B")
    .child(statusLabel(status, isPersistent).toUpperCase());
}

function roleIndent(role) {
  if (role === "project-lead") return 0;
  return 14;
}

function rolePrefix(role) {
  if (role === "project-lead") return "";
  return "├ ";
}

function tinyBtn(label, action, c, opts = {}) {
  return h_flex()
    .h(22)
    .px(7)
    .rounded(0)
    .items_center()
    .justify_center()
    .cursor_pointer()
    .bg(opts.primary ? c.solid : c.bg)
    .text_color(opts.primary ? c.solidFg : c.fg)
    .text_size(10)
    .font_bold()
    .border_1()
    .border_color(opts.primary ? c.solid : c.borderStrong)
    .hover((s) => s.bg(opts.primary ? "#BEF264" : c.hover).border_color(c.accent))
    .on_click(action)
    .child(label.toUpperCase());
}

export default class AccExplorer extends View {
  init(_props, cx) {
    this.config = normalizeConfig({});
    this.state = { ...normalizeState({}), engine: { status: "stopped" } };
    this.collapsed = new Set();
    this.centerMode = "tab";
    this.branches = {};

    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.load();
      await this.loadBranches();
      cx.notify();
    });

    // Lightweight local file read only (no AI calls, no orchestration logic)
    cx.timer.every(3000, (cx) => {
      if (window()?.visible === false) return;
      this.load().finally(() => cx.notify());
    });

    cx.timer.every(8000, (cx) => {
      if (window()?.visible === false) return;
      this.loadBranches().finally(() => cx.notify());
    });
  }

  async loadBranches() {
    const entries = Object.entries(this.config.projects ?? {});
    for (const [id, project] of entries) {
      if (!project?.folder) continue;
      try {
        const res = await exec("git", ["-C", project.folder, "branch", "--show-current"]);
        const branch = res.code === 0 ? (res.stdout ?? "").trim() : "";
        this.branches[id] = branch || null;
      } catch {
        this.branches[id] = null;
      }
    }
  }

  async load() {
    const [rawCfg, rawSt] = await Promise.all([
      readTextFile(CONFIG_FILE).catch(() => null),
      readTextFile(STATE_FILE).catch(() => null),
    ]);
    try {
      this.config = normalizeConfig(rawCfg ? JSON.parse(rawCfg) : {});
    } catch {
      // Keep last valid config
    }
    try {
      const parsed = rawSt ? JSON.parse(rawSt) : {};
      this.state = {
        ...normalizeState(parsed),
        engine: parsed?.engine ?? { status: "stopped" },
      };
    } catch {
      // Keep last valid state
    }
  }

  roleMeta(role) {
    return this.config.roles?.[role] ?? { label: role, short: role };
  }

  roleAgent(id, project, role) {
    const ps = this.state.projects?.[id] ?? {};
    const savedAddr = ps.agents?.[role]?.address;
    const byLive = savedAddr && agents().find((a) => a.address === savedAddr);
    if (byLive) return byLive;

    const roleAliases = {
      master: [`${id}-master`],
      "project-lead": [`${id}-project-lead`, `${id}-lead`],
      developer: [`${id}-developer-`, `${id}-dev-`],
      reviewer: [`${id}-reviewer-`, `${id}-review-`],
      tester: [`${id}-tester-`, `${id}-test-`],
    }[role] ?? [`${id}-${role}-`];
    const term = terminals().find((t) => {
      if (t.state !== "live" || isPlainShell(t)) return false;
      if (savedAddr && t.address === savedAddr) return true;
      if (role === "master" || role === "project-lead") return roleAliases.includes(t.name);
      return roleAliases.some((prefix) => t.name?.startsWith(prefix));
    });
    if (term) {
      return {
        address: term.address,
        status: normTermStatus(term, ps.agents?.[role]?.status),
        space: term.labels?.["herdr.space"] ?? ps.space_id ?? null,
        focused: false,
      };
    }

    const label = this.roleMeta(role).label;
    return agents().find(
      (a) =>
        ((ps.space_id && a.space === ps.space_id) || a.space_name === project.label)
        && (a.tab_name === label || a.pane_name === label)
    ) ?? null;
  }

  globalMasterAgent() {
    const isProjectRole = (name) => {
      const n = (name ?? "").toLowerCase();
      return n.endsWith("-project-lead")
        || n.endsWith("-lead")
        || n.includes("-developer-")
        || n.includes("-dev-")
        || n.includes("-reviewer-")
        || n.includes("-review-")
        || n.includes("-tester-")
        || n.includes("-test-");
    };
    const savedAddr = this.state.master?.address;
    const byLive = savedAddr && agents().find((a) => a.address === savedAddr && !isProjectRole(a.name));
    if (byLive) return byLive;
    const term = terminals().find(
      (t) =>
        t.state === "live"
        && !isPlainShell(t)
        && !isProjectRole(t.name)
        && ((savedAddr && t.address === savedAddr)
          || t.name === "master-orchestrator"
          || t.name === "yuna"
          || t.title === "Yuna"
          || t.title === "Master Orchestrator")
    );
    if (term) {
      return {
        address: term.address,
        status: normTermStatus(term, this.state.master?.status),
        space: term.labels?.["herdr.space"] ?? this.state.master?.space_id ?? null,
        focused: false,
      };
    }
    return agents().find(
      (a) => !isProjectRole(a.name) && (a.tab_name === "Master Orchestrator" || a.pane_name === "Master Orchestrator")
    ) ?? null;
  }

  startGlobalMaster() {
    if (this.globalMasterAgent()) {
      notify({ title: "MASTER SUDAH AKTIF", body: "Master Orchestrator sedang berjalan.", level: "info" });
      return;
    }
    const masterCfg = this.config.master ?? {};
    const runtimeId = masterCfg.runtime ?? "antigravity";
    const runtime = this.config.runtimes?.[runtimeId];
    if (!runtime) {
      notify({ title: "RUNTIME TIDAK ADA", body: runtimeId, level: "error" });
      return;
    }
    const prompt = buildRolePrompt(
      "master",
      null,
      null,
      this.roleMeta("master"),
      this.config.projects
    );
    run("space.new", {
      name: "Yuna",
      folder: masterCfg.folder || "C:\\Users\\Ardiansyah\\yuna-workspace",
      tab: "Yuna",
      argv: buildLaunchArgv(runtime, prompt, masterCfg.profile),
      focus: true,
    });
    notify({ title: "STARTING MASTER", body: `Global Master · ${runtime.label}`, level: "success" });
  }

  startProjectLead(id, project) {
    if (this.roleAgent(id, project, "project-lead")) {
      notify({ title: "LEAD SUDAH AKTIF", body: project.label, level: "info" });
      return;
    }
    const runtimeId = project.assignments?.["project-lead"] ?? "antigravity";
    const runtime = this.config.runtimes?.[runtimeId];
    if (!runtime) {
      notify({ title: "RUNTIME TIDAK ADA", body: runtimeId, level: "error" });
      return;
    }
    const prompt = buildRolePrompt("project-lead", project, null, this.roleMeta("project-lead"));
    run("space.new", {
      name: project.label,
      folder: project.folder,
      tab: this.roleMeta("project-lead").label,
      argv: buildLaunchArgv(runtime, prompt, project.profiles?.["project-lead"]),
      focus: true,
    });
    notify({ title: "STARTING PROJECT LEAD", body: `${project.label} · ${runtime.label}`, level: "success" });
  }

  toggleCenterMode() {
    this.centerMode = this.centerMode === "tab" ? "agent" : "tab";
    run("layout.select", {
      stack: "center-view",
      child: this.centerMode === "tab" ? "center-tab" : "center-agent",
    });
  }

  renderMasterCard(c) {
    const masterAgent = this.globalMasterAgent();
    const status = masterAgent?.status ?? this.state.master?.status ?? "stopped";
    const runtimeId = this.config.master?.runtime ?? "antigravity";
    const runtime = this.config.runtimes?.[runtimeId];

    return v_flex()
      .w_full()
      .p(8)
      .gap(6)
      .rounded(0)
      .bg(c.card)
      .border_2()
      .border_color(masterAgent?.focused ? c.accent : c.border)
      .child(
        h_flex()
          .w_full()
          .gap(8)
          .items_center()
          .child(roleIconTile("master", Boolean(masterAgent), c, 40))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).truncate().child(this.config.master?.label || "Yuna"))
                  .child(statusBadge(status, c, true))
              )
              .child(
                h_flex()
                  .gap(5)
                  .items_center()
                  .child(runtimeIcon(runtimeId, runtime?.label ?? runtimeId, c))
                  .child(
                    div()
                      .flex_1()
                      .text_size(10)
                      .text_color(c.muted)
                      .truncate()
                      .child([
                        masterAgent ? `${masterAgent.address} · Project Coordinator` : "Project Coordinator",
                        profileTag(this.config.master?.profile),
                      ].filter(Boolean).join(" · "))
                  )
                  .when(Boolean(masterAgent), (el) =>
                    el.child(tinyBtn("Focus", () => run("agent.focus", { terminal: masterAgent.address }), c, { primary: true }))
                  )
                  .when(!masterAgent, (el) =>
                    el.child(tinyBtn("Start", () => this.startGlobalMaster(), c, { primary: true }))
                  )
              )
          )
      );
  }

  renderRole(id, project, role, c) {
    const agent = this.roleAgent(id, project, role);
    const status = agent?.status ?? "stopped";
    const runtimeId = project.assignments?.[role] ?? "antigravity";
    const runtime = this.config.runtimes?.[runtimeId];
    const meta = this.roleMeta(role);
    const st = roleStyle(role);
    const lifecycle = lifecycleFor(role, project);

    return h_flex()
      .w_full()
      .ml(role === "project-lead" ? 0 : 10)
      .px(6)
      .py(5)
      .gap(7)
      .items_center()
      .rounded(0)
      .cursor_pointer()
      .bg(agent?.focused ? c.selected : c.bg)
      .border_1()
      .border_color(agent?.focused ? c.accent : agent ? st.color : c.border)
      .hover((s) => s.bg(c.hover).border_color(st.color))
      .on_click(() => {
        if (agent) run("agent.focus", { terminal: agent.address });
        else if (role === "project-lead") this.startProjectLead(id, project);
      })
      .child(roleIconTile(role, Boolean(agent), c, 24))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(
            h_flex()
              .w_full()
              .gap(4)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .text_size(11)
                  .font_bold()
                  .text_color(agent ? c.fg : c.muted)
                  .truncate()
                  .child(meta.label ?? meta.short ?? role)
              )
              .child(statusBadge(status, c, lifecycle === "persistent"))
          )
          .child(
            h_flex()
              .w_full()
              .gap(5)
              .items_center()
              .child(runtimeIcon(runtimeId, runtime?.label ?? runtimeId, c))
              .child(
                div()
                  .flex_1()
                  .text_size(9)
                  .text_color(c.dim)
                  .truncate()
                  .child([
                    st.duty,
                    lifecycle === "persistent" ? "P" : "",
                    profileTag(project.profiles?.[role]),
                  ].filter(Boolean).join(" · "))
              )
              .when(Boolean(agent), (el) =>
                el.child(tinyBtn("Intip", (_e, cx) => {
                  cx?.stop_propagation?.();
                  run("terminal.peek", { terminal: agent.address });
                }, c))
              )
              .when(Boolean(agent) && role !== "project-lead" && ["done", "idle"].includes(status), (el) =>
                el.child(tinyBtn("Stop", (_e, cx) => {
                  cx?.stop_propagation?.();
                  run("terminal.kill", { terminal: agent.address });
                }, c))
              )
              .when(!agent && role === "project-lead", (el) =>
                el.child(tinyBtn("Start", (_e, cx) => {
                  cx?.stop_propagation?.();
                  this.startProjectLead(id, project);
                }, c, { primary: true }))
              )
          )
      );
  }

  renderProject(id, project, c) {
    const isOff = project.enabled === false;
    const collapsed = isOff || this.collapsed.has(id);
    const statuses = PROJECT_ROLE_ORDER.map((r) => this.roleAgent(id, project, r)?.status).filter(Boolean);
    const agg = isOff ? "stopped" : statuses.length ? worstStatus(statuses) : (this.state.projects?.[id]?.status ?? "stopped");
    const activeCount = statuses.length;
    const branch = this.branches[id] ?? null;

    return v_flex()
      .w_full()
      .rounded(0)
      .bg(c.card)
      .border_2()
      .border_color(isOff ? c.border : c.border)
      .overflow_hidden()
      .child(
        v_flex()
          .w_full()
          .px(8)
          .py(6)
          .gap(4)
          .cursor_pointer()
          .hover((s) => s.bg(c.hover))
          .on_click(() => {
            if (isOff) return;
            if (collapsed) this.collapsed.delete(id);
            else this.collapsed.add(id);
          })
          .child(
            h_flex()
              .w_full()
              .gap(6)
              .items_center()
              .child(div().text_size(10).text_color(c.dim).child(collapsed ? "▸" : "▾"))
              .child(div().w(7).h(7).rounded(0).bg(statusColor(agg, c)))
              .child(div().flex_1().text_size(12).font_bold().text_color(isOff ? c.dim : c.fg).truncate().child(project.label))
              .when(isOff, (el) =>
                el.child(div().px(5).h(16).flex().items_center().bg(c.offBg).border_1().border_color(c.borderStrong).text_size(9).font_bold().text_color(c.muted).child("OFF"))
              )
              .when(!isOff, (el) =>
                el.child(div().text_size(10).font_bold().text_color(c.muted).child(`${activeCount}/4`))
              )
          )
          .when(Boolean(branch), (el) =>
            el.child(
              h_flex()
                .pl(18)
                .gap(4)
                .items_center()
                .child(svg("icons/git.svg").size(10).text_color("#F97316"))
                .child(
                  div()
                    .px(4)
                    .bg(c.bg)
                    .border_1()
                    .border_color(c.border)
                    .text_size(9)
                    .font_bold()
                    .text_color("#FDBA74")
                    .truncate()
                    .child(branch)
                )
            )
          )
      )
      .when(!collapsed, (el) =>
        el.child(
          v_flex()
            .w_full()
            .px(6)
            .pb(6)
            .gap(4)
            .children(PROJECT_ROLE_ORDER.map((r) => this.renderRole(id, project, r, c)))
        )
      );
  }

  renderOtherSpaces(c) {
    const projectLabels = new Set(Object.values(this.config.projects ?? {}).map((p) => p.label));
    const projectSpaceIds = new Set(
      Object.values(this.state.projects ?? {}).map((p) => p.space_id).filter(Boolean)
    );
    const otherSpaces = spaces().filter(
      (s) => !projectLabels.has(s.name) && !projectSpaceIds.has(s.id)
    );
    const masterAddr = this.globalMasterAgent()?.address ?? this.state.master?.address ?? null;
    const otherAgents = agents().filter(
      (a) =>
        a.address !== masterAddr
        && a.space_name !== "Master"
        && !projectLabels.has(a.space_name)
        && !projectSpaceIds.has(a.space)
    );

    if (!otherSpaces.length && !otherAgents.length) return div();

    return v_flex()
      .w_full()
      .pt(6)
      .gap(4)
      .child(
        div()
          .px(4)
          .text_size(10)
          .font_medium()
          .text_color(c.dim)
          .child("OTHER LIVE AGENTS")
      )
      .children(
        otherAgents.map((a) =>
          h_flex()
            .w_full()
            .px(6)
            .py(5)
            .gap(6)
            .items_center()
            .rounded(0)
            .bg(a.focused ? c.selected : c.card)
            .border_1()
            .border_color(a.focused ? c.accent : c.border)
            .cursor_pointer()
            .hover((s) => s.bg(c.hover).border_color(c.accent))
            .on_click(() => run("agent.focus", { terminal: a.address }))
            .child(runtimeIcon(a.app ?? a.program?.id ?? "agent", a.app ?? a.program?.name ?? a.tab_name, c))
            .child(
              div()
                .flex_1()
                .text_size(11)
                .font_bold()
                .text_color(c.fg)
                .truncate()
                .child(a.space_name)
            )
            .child(statusBadge(a.status, c))
            .child(div().text_size(9).text_color(c.dim).child(a.address))
        )
      );
  }

  render() {
    const c = pal();
    const entries = Object.entries(this.config.projects ?? {});
    const engineRunning = this.state.engine?.status === "running";

    return v_flex()
      .w_full()
      .h_full()
      .bg(c.bg)
      .child(
        h_flex()
          .w_full()
          .h(42)
          .px(10)
          .gap(6)
          .items_center()
          .border_b_1()
          .border_color(c.border)
          .child(div().w(7).h(7).rounded(0).bg(engineRunning ? c.working : c.dim))
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("COMMAND CENTER"))
          .child(
            tinyBtn(
              this.centerMode === "tab" ? "Mode: Tab" : "Mode: Agent",
              () => this.toggleCenterMode(),
              c
            )
          )
      )
      .child(
        v_flex()
          .id("acc-exp-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .p(8)
          .gap(8)
          .child(
            div()
              .px(2)
              .text_size(10)
              .font_medium()
              .text_color(c.dim)
              .child("GLOBAL ORCHESTRATOR")
          )
          .child(this.renderMasterCard(c))
          .child(
            h_flex()
              .pt(4)
              .px(2)
              .items_center()
              .child(div().flex_1().text_size(10).font_medium().text_color(c.dim).child("PROJECTS"))
              .child(tinyBtn("+ Config", () => run("mod.open", { name: "orchestrator" }), c))
          )
          .children(
            entries.length
              ? entries.map(([id, project]) => this.renderProject(id, project, c))
              : [
                div()
                  .p(10)
                  .text_size(11)
                  .text_color(c.muted)
                  .child("Belum ada project. Klik + Config."),
              ]
          )
          .child(this.renderOtherSpaces(c))
      )
      .child(
        h_flex()
          .w_full()
          .h(34)
          .px(10)
          .gap(6)
          .items_center()
          .border_t_1()
          .border_color(c.border)
          .child(
            div()
              .flex_1()
              .text_size(10)
              .text_color(c.muted)
              .child(`Engine: ${engineRunning ? "RUNNING" : "STOPPED"}`)
          )
          .child(tinyBtn("Settings", () => run("app.settings"), c))
      );
  }
}
