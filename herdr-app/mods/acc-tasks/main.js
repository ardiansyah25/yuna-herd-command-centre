import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  notify,
  readTextFile,
  run,
  window,
} from "herdr";

const CONFIG_FILE = `${appHome()}/orchestration.json`;
const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;
const ENGINE_SCRIPT = `${appHome()}/orchestrator/engine.mjs`;
const WORKER_ROLES = [
  ["developer", "Dev", "Developer", "Implementasi", "mods/acc-explorer/icons/dev.svg", "#38BDF8"],
  ["reviewer", "Review", "Reviewer", "Code review", "mods/acc-explorer/icons/review.svg", "#C084FC"],
  ["tester", "Test", "Tester", "Pengujian", "mods/acc-explorer/icons/test.svg", "#22D3EE"],
];
const STAGES = [
  ["planned", "PLAN"],
  ["dispatched", "DISPATCH"],
  ["reported", "REPORT"],
  ["validated", "VALID"],
];

function pal() {
  return {
    bg: "#0B0B0F",
    card: "#14141A",
    hover: "#1F1F29",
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

function runtimeIconPath(runtimeId) {
  return {
    antigravity: "icons/antigravity.svg",
    claude: "icons/claude.svg",
    codex: "icons/codex.svg",
    pi: "icons/pi.svg",
  }[runtimeId] ?? "icons/agent.svg";
}

function statusColor(status, c) {
  return {
    working: c.working,
    dispatched: c.done,
    planned: c.idle,
    reported: c.unknown,
    validated: c.working,
    stopped: c.offBg,
    failed: c.blocked,
    error: c.blocked,
    unknown: c.unknown,
  }[status] ?? c.offBg;
}

function statusLabel(status) {
  return {
    working: "KERJA",
    dispatched: "DIKIRIM",
    planned: "RENCANA",
    reported: "LAPOR",
    validated: "VALID",
    stopped: "NGANGGUR",
    failed: "GAGAL",
    error: "ERROR",
    unknown: "CEK!",
  }[status] ?? "KOSONG";
}

function stageIndex(status) {
  if (status === "planned") return 0;
  if (status === "dispatched" || status === "working") return 1;
  if (status === "reported") return 2;
  if (status === "validated" || status === "stopped") return 3;
  return -1;
}

function fmtTime(ts) {
  if (!ts) return "—";
  try {
    return new Date(ts).toTimeString().slice(0, 8);
  } catch {
    return "—";
  }
}

function lastTaskTime(task) {
  return task?.validated_at ?? task?.reported_at ?? task?.dispatched_at ?? task?.created_at ?? null;
}

function btn(label, action, c, opts = {}) {
  return h_flex()
    .h(25)
    .px(8)
    .rounded(0)
    .items_center()
    .justify_center()
    .cursor_pointer()
    .bg(opts.primary ? c.solid : opts.danger ? c.blocked : c.bg)
    .text_color(opts.primary ? c.solidFg : opts.danger ? "#FFFFFF" : c.fg)
    .text_size(10)
    .font_bold()
    .border_1()
    .border_color(opts.primary ? c.solid : opts.danger ? c.blocked : c.borderStrong)
    .hover((s) => s.border_color(c.accent))
    .on_click(action)
    .child(label.toUpperCase());
}

function metaCell(label, value, c, color = null) {
  return v_flex()
    .flex_1()
    .px(7)
    .py(5)
    .gap(1)
    .bg(c.bg)
    .border_1()
    .border_color(c.border)
    .child(div().text_size(8.5).font_bold().text_color(c.dim).child(label))
    .child(div().text_size(10.5).font_bold().text_color(color ?? c.fg).truncate().child(value));
}

export default class AccTasks extends View {
  init(_props, cx) {
    this.config = { projects: {} };
    this.state = { projects: {} };
    this.selectedProject = null;
    this.taskRole = "developer";
    this.taskIdInput = InputState.new({ placeholder: "Task ID (cth: DA-001)" });
    this.taskPromptInput = TextareaState.new({ placeholder: "Instruksi & acceptance criteria…", rows: 4 });
    this.taskPromptInput.set_auto_grow(3, 8);

    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.load();
      cx.notify();
    });

    cx.timer.every(3000, (cx) => {
      if (window()?.visible === false) return;
      this.load().finally(() => cx.notify());
    });
  }

  close() {
    this.taskIdInput?.release?.();
    this.taskPromptInput?.release?.();
  }

  async load() {
    const [rawCfg, rawSt] = await Promise.all([
      readTextFile(CONFIG_FILE).catch(() => null),
      readTextFile(STATE_FILE).catch(() => null),
    ]);
    try {
      this.config = rawCfg ? JSON.parse(rawCfg) : { projects: {} };
    } catch {
      // Keep last valid
    }
    try {
      this.state = rawSt ? JSON.parse(rawSt) : { projects: {} };
    } catch {
      // Keep last valid
    }
    const ids = Object.keys(this.config.projects ?? {});
    if (!this.selectedProject || !this.config.projects?.[this.selectedProject]) {
      this.selectedProject = ids[0] ?? null;
    }
  }

  async runEngine(args, successTitle = null) {
    const res = await exec("node", [ENGINE_SCRIPT, ...args]);
    if (res.code !== 0) {
      notify({
        title: "TASK ENGINE ERROR",
        body: res.stderr || res.stdout || "Perintah gagal",
        level: "error",
      });
      return false;
    }
    await this.load();
    if (successTitle) notify({ title: successTitle, body: args.slice(1, 3).join(" · "), level: "success" });
    return true;
  }

  async planTask(cx) {
    if (!this.selectedProject) return;
    const taskId = (this.taskIdInput.value?.() ?? "").trim() || `T-${Date.now().toString().slice(-4)}`;
    const prompt = (this.taskPromptInput.value?.() ?? "").trim();
    if (!prompt) {
      notify({ title: "PROMPT KOSONG", body: "Tulis instruksi task terlebih dahulu.", level: "warning" });
      return;
    }
    const ok = await this.runEngine(["plan-task", this.selectedProject, this.taskRole, taskId, prompt], "TASK PLANNED");
    if (ok) {
      this.taskIdInput.set_value("");
      this.taskPromptInput.set_value("");
      cx?.notify?.();
    }
  }

  renderStepper(status, c) {
    const idx = stageIndex(status);
    return h_flex()
      .w_full()
      .gap(4)
      .children(
        STAGES.map(([key, label], i) => {
          const done = idx >= i && idx >= 0;
          const active = idx === i;
          return v_flex()
            .flex_1()
            .gap(3)
            .child(
              div()
                .w_full()
                .h(4)
                .bg(done ? (active && key !== "validated" ? c.idle : c.accent) : c.offBg)
            )
            .child(
              div()
                .text_size(8)
                .font_bold()
                .text_color(done ? c.fg : c.dim)
                .child(label)
            );
        })
      );
  }

  renderWorkerCard(projectId, project, ps, [role, _short, label, duty, icon, roleColor], c) {
    const task = ps.tasks?.[role] ?? null;
    const st = task?.status ?? null;
    const bgCol = statusColor(st, c);
    const isMuted = !st || st === "stopped";
    const runtimeId = project?.assignments?.[role] ?? "antigravity";
    const agentAddr = task?.agent_address ?? ps.agents?.[role]?.address ?? null;
    const liveAgent = agentAddr ? agents().find((a) => a.address === agentAddr) : null;
    const confidence = task?.completion_confidence ?? "—";

    return v_flex()
      .w_full()
      .bg(c.card)
      .border_2()
      .border_color(st === "working" || st === "dispatched" ? roleColor : st === "reported" ? c.idle : c.border)
      .child(div().w_full().h(3).bg(task ? roleColor : c.offBg))
      .child(
        v_flex()
          .p(10)
          .gap(8)
          .child(
            h_flex()
              .items_center()
              .gap(8)
              .child(
                h_flex()
                  .w(28)
                  .h(28)
                  .flex_none()
                  .items_center()
                  .justify_center()
                  .bg(task ? roleColor : c.bg)
                  .border_1()
                  .border_color(roleColor)
                  .text_color(task ? "#09090B" : roleColor)
                  .child(svg(icon).size(15))
              )
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(2)
                  .child(div().text_size(12.5).font_bold().text_color(c.fg).truncate().child(label))
                  .child(
                    h_flex()
                      .gap(5)
                      .items_center()
                      .child(svg(runtimeIconPath(runtimeId)).size(10).text_color(c.muted))
                      .child(div().text_size(9.5).text_color(c.muted).child(`${duty} · ${runtimeId}`))
                  )
              )
              .child(
                h_flex()
                  .h(20)
                  .px(6)
                  .items_center()
                  .bg(isMuted ? c.offBg : bgCol)
                  .border_1()
                  .border_color(isMuted ? c.borderStrong : "#09090B")
                  .text_size(9.5)
                  .font_bold()
                  .text_color(isMuted ? c.muted : st === "failed" || st === "error" ? "#FFFFFF" : "#09090B")
                  .child(statusLabel(st))
              )
          )
          .child(this.renderStepper(st, c))
          .when(Boolean(task), (el) =>
            el
              .child(
                h_flex()
                  .w_full()
                  .gap(5)
                  .child(metaCell("TASK ID", task.task_id ?? "—", c, c.accent))
                  .child(metaCell("AGENT", liveAgent ? `${liveAgent.address} (${liveAgent.status})` : (agentAddr ?? "—"), c))
                  .child(metaCell("CONF", confidence.toUpperCase(), c, confidence === "unknown" ? c.blocked : c.fg))
                  .child(metaCell("TIME", fmtTime(lastTaskTime(task)), c))
              )
              .child(
                v_flex()
                  .w_full()
                  .p(8)
                  .gap(2)
                  .bg(c.bg)
                  .border_1()
                  .border_color(c.border)
                  .child(div().text_size(8.5).font_bold().text_color(c.dim).child("INSTRUKSI"))
                  .child(div().text_size(11).text_color(c.fg).child(task.prompt || "—"))
              )
              .child(
                h_flex()
                  .gap(5)
                  .justify_end()
                  .when(Boolean(liveAgent), (r) =>
                    r
                      .child(btn("Intip", () => run("terminal.peek", { terminal: liveAgent.address }), c))
                      .child(btn("Focus", () => run("agent.focus", { terminal: liveAgent.address }), c))
                  )
                  .when(task.status === "planned", (r) =>
                    r.child(btn("Dispatch", () => this.runEngine(["dispatch", projectId, role], "WORKER DISPATCHED"), c, { primary: true }))
                  )
                  .when(["dispatched", "working"].includes(task.status), (r) =>
                    r.child(btn("Mark Reported", () => this.runEngine(["mark-reported", projectId, role], "TASK REPORTED"), c))
                  )
                  .when(task.status === "reported", (r) =>
                    r.child(btn("Validate", () => this.runEngine(["validate", projectId, role, "high"], "TASK VALIDATED"), c, { primary: true }))
                  )
              )
          )
          .when(!task, (el) =>
            el.child(
              h_flex()
                .w_full()
                .px(8)
                .py(7)
                .bg(c.bg)
                .border_1()
                .border_color(c.border)
                .child(div().text_size(10.5).text_color(c.dim).child("Belum ada task aktif untuk worker ini. Buat di form PLAN TASK di atas."))
            )
          )
      );
  }

  render() {
    const c = pal();
    const projectIds = Object.keys(this.config.projects ?? {});
    const projectId = this.selectedProject;
    const project = projectId ? this.config.projects?.[projectId] : null;
    const ps = projectId ? (this.state.projects?.[projectId] ?? {}) : {};

    const tasks = WORKER_ROLES.map(([r]) => ps.tasks?.[r]).filter(Boolean);
    const cntPlanned = tasks.filter((t) => t.status === "planned").length;
    const cntActive = tasks.filter((t) => ["dispatched", "working"].includes(t.status)).length;
    const cntReported = tasks.filter((t) => t.status === "reported").length;
    const cntValid = tasks.filter((t) => ["validated", "stopped"].includes(t.status)).length;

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
          .child(div().w(7).h(7).bg(c.accent))
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("TASKS"))
          .child(btn("↻", () => this.runEngine(["reconcile"]), c))
      )
      .when(projectIds.length > 1, (el) =>
        el.child(
          h_flex()
            .px(10)
            .pt(8)
            .gap(5)
            .flex_wrap()
            .children(projectIds.map((id) => btn(id, () => { this.selectedProject = id; }, c, { primary: id === projectId })))
        )
      )
      .child(
        v_flex()
          .id("acc-tasks-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .p(10)
          .gap(10)
          .when(!projectId, (el) =>
            el.child(div().p(10).text_size(11).text_color(c.muted).child("Belum ada project. Tambahkan di Config."))
          )
          .when(Boolean(projectId), (el) =>
            el
              .child(
                h_flex()
                  .w_full()
                  .gap(5)
                  .children([
                    ["PLAN", cntPlanned, c.idle],
                    ["AKTIF", cntActive, c.done],
                    ["LAPOR", cntReported, c.unknown],
                    ["VALID", cntValid, c.accent],
                  ].map(([lbl, val, col]) =>
                    v_flex()
                      .flex_1()
                      .bg(c.card)
                      .border_2()
                      .border_color(c.border)
                      .child(div().w_full().h(3).bg(col))
                      .child(
                        v_flex()
                          .px(7)
                          .py(6)
                          .gap(1)
                          .child(div().text_size(8.5).font_bold().text_color(c.dim).child(lbl))
                          .child(div().text_size(16).font_bold().text_color(col).child(`${val}`))
                      )
                  ))
              )
              .child(
                v_flex()
                  .w_full()
                  .p(10)
                  .gap(7)
                  .bg(c.card)
                  .border_2()
                  .border_color(c.border)
                  .child(div().text_size(10).font_bold().text_color(c.fg).child(`PLAN TASK · ${projectId.toUpperCase()}`))
                  .child(
                    h_flex()
                      .gap(5)
                      .children(
                        WORKER_ROLES.map(([role, short]) =>
                          btn(short, () => { this.taskRole = role; }, c, { primary: this.taskRole === role })
                        )
                      )
                  )
                  .child(
                    div()
                      .h(30)
                      .px(9)
                      .flex()
                      .items_center()
                      .bg(c.bg)
                      .border_1()
                      .border_color(c.borderStrong)
                      .child(Input.new(this.taskIdInput).h_full().text_size(11.5).text_color(c.fg))
                  )
                  .child(
                    div()
                      .w_full()
                      .px(9)
                      .py(6)
                      .bg(c.bg)
                      .border_1()
                      .border_color(c.borderStrong)
                      .child(Textarea.new(this.taskPromptInput).w_full().text_size(11.5).text_color(c.fg))
                  )
                  .child(
                    h_flex()
                      .justify_end()
                      .child(btn("+ Plan Task", (_e, cx) => this.planTask(cx), c, { primary: true }))
                  )
              )
              .children(WORKER_ROLES.map((meta) => this.renderWorkerCard(projectId, project, ps, meta, c)))
          )
      )
      .child(
        h_flex()
          .w_full()
          .h(34)
          .px(10)
          .items_center()
          .border_t_1()
          .border_color(c.border)
          .child(div().text_size(10).text_color(c.dim).child("Headless orch-engine · Dispatch via hc"))
      );
  }
}
