import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  notify,
  props,
  readTextFile,
  run,
  window,
} from "herdr";

const CONFIG_FILE = `${appHome()}/orchestration.json`;
const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;
const ENGINE_SCRIPT = `${appHome()}/orchestrator/engine.mjs`;
const WORKER_ROLES = ["developer", "reviewer", "tester"];

const COLUMNS = [
  { key: "plan", label: "PLAN", color: "#FACC15", match: (s) => s === "planned" },
  { key: "work", label: "KERJA", color: "#A3E635", match: (s) => ["dispatched", "working"].includes(s) },
  { key: "review", label: "REVIEW", color: "#F59E0B", match: (s) => s === "reported" },
  { key: "done", label: "DONE", color: "#22D3EE", match: (s) => ["validated", "stopped"].includes(s) },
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
  };
}

function roleStyle(role) {
  return {
    developer: { icon: "mods/acc-explorer/icons/dev.svg", color: "#38BDF8", short: "DEV" },
    reviewer: { icon: "mods/acc-explorer/icons/review.svg", color: "#C084FC", short: "REV" },
    tester: { icon: "mods/acc-explorer/icons/test.svg", color: "#22D3EE", short: "TST" },
  }[role] ?? { icon: "mods/acc-explorer/icons/dev.svg", color: "#A1A1AA", short: role };
}

function btn(label, action, c, opts = {}) {
  return h_flex()
    .h(22)
    .px(7)
    .rounded(0)
    .items_center()
    .justify_center()
    .cursor_pointer()
    .bg(opts.primary ? c.solid : c.bg)
    .text_color(opts.primary ? c.solidFg : c.fg)
    .text_size(9.5)
    .font_bold()
    .border_1()
    .border_color(opts.primary ? c.solid : c.borderStrong)
    .hover((s) => s.border_color(c.accent))
    .on_click(action)
    .child(label.toUpperCase());
}

export default class AccKanban extends View {
  init(_props, cx) {
    this.config = { projects: {} };
    this.state = { projects: {} };
    this.filterProject = "all";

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
  }

  async callEngine(args, okTitle = null) {
    const res = await exec("node", [ENGINE_SCRIPT, ...args]);
    if (res.code !== 0) {
      notify({ title: "KANBAN ERROR", body: res.stderr || res.stdout || "Perintah gagal", level: "error" });
      return;
    }
    await this.load();
    if (okTitle) notify({ title: okTitle, body: args.slice(1, 3).join(" · "), level: "success" });
  }

  collectTasks() {
    const list = [];
    for (const [projectId, ps] of Object.entries(this.state.projects ?? {})) {
      if (this.filterProject !== "all" && this.filterProject !== projectId) continue;
      for (const role of WORKER_ROLES) {
        const task = ps.tasks?.[role];
        if (task) list.push({ projectId, role, ...task });
      }
    }
    return list;
  }

  renderCard(task, liveAgents, c) {
    const rs = roleStyle(task.role);
    const live = task.agent_address ? liveAgents.find((a) => a.address === task.agent_address) : null;

    return v_flex()
      .w_full()
      .p(8)
      .gap(6)
      .bg(c.bg)
      .border_2()
      .border_color(live ? rs.color : c.border)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            h_flex()
              .w(20)
              .h(20)
              .flex_none()
              .items_center()
              .justify_center()
              .bg(c.card)
              .border_1()
              .border_color(rs.color)
              .text_color(rs.color)
              .child(svg(rs.icon).size(11))
          )
          .child(div().flex_1().text_size(11).font_bold().text_color(c.fg).truncate().child(task.task_id ?? task.role))
          .child(div().px(4).h(16).flex().items_center().bg(c.card).border_1().border_color(c.border).text_size(8.5).font_bold().text_color(rs.color).child(rs.short))
      )
      .child(div().text_size(9).font_bold().text_color(c.dim).truncate().child(task.projectId))
      .when(Boolean(task.prompt), (el) =>
        el.child(div().text_size(10.5).text_color(c.muted).child(task.prompt))
      )
      .child(
        h_flex()
          .gap(4)
          .flex_wrap()
          .justify_end()
          .when(Boolean(live), (r) =>
            r
              .child(btn("Intip", () => run("terminal.peek", { terminal: live.address }), c))
              .child(btn("Focus", () => run("agent.focus", { terminal: live.address }), c))
          )
          .when(task.status === "planned", (r) =>
            r.child(btn("Dispatch", () => this.callEngine(["dispatch", task.projectId, task.role], "WORKER DISPATCHED"), c, { primary: true }))
          )
          .when(["dispatched", "working"].includes(task.status), (r) =>
            r.child(btn("Report", () => this.callEngine(["mark-reported", task.projectId, task.role], "TASK REPORTED"), c))
          )
          .when(task.status === "reported", (r) =>
            r.child(btn("Validate", () => this.callEngine(["validate", task.projectId, task.role, "high"], "TASK VALIDATED"), c, { primary: true }))
          )
      );
  }

  render() {
    const c = pal();
    const isWide = props()?.wide === true;
    const projectIds = Object.keys(this.config.projects ?? {});
    const allTasks = this.collectTasks();
    const liveAgents = agents();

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
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("KANBAN"))
          .child(div().text_size(10).font_bold().text_color(c.muted).child(`${allTasks.length} TASK`))
          .when(!isWide, (el) =>
            el.child(
              btn("Open Tab", () => run("tab.new", { name: "Kanban", mod: "acc-kanban", props: { wide: true } }), c, { primary: true })
            )
          )
          .child(btn("↻", () => this.callEngine(["reconcile"]), c))
      )
      .child(
        h_flex()
          .w_full()
          .px(8)
          .py(6)
          .gap(4)
          .flex_wrap()
          .border_b_1()
          .border_color(c.border)
          .child(btn("All", () => { this.filterProject = "all"; }, c, { primary: this.filterProject === "all" }))
          .children(
            projectIds.map((id) =>
              btn(id, () => { this.filterProject = id; }, c, { primary: this.filterProject === id })
            )
          )
      )
      .child(
        div()
          .id("acc-kanban-x")
          .flex_1()
          .min_h(0)
          .min_w(0)
          .w_full()
          .when(!isWide, (el) => el.overflow_x_scrollbar())
          .child(
            h_flex()
              .h_full()
              .when(isWide, (el) => el.w_full())
              .when(!isWide, (el) => el.w(COLUMNS.length * 230 + (COLUMNS.length - 1) * 10 + 20))
              .p(10)
              .gap(10)
              .items_stretch()
              .children(
                COLUMNS.map((col) => {
                  const colTasks = allTasks.filter((t) => col.match(t.status));
                  return v_flex()
                    .when(isWide, (el) => el.flex_1().min_w(0))
                    .when(!isWide, (el) => el.w(230).flex_none())
                    .h_full()
                    .bg(c.card)
                    .border_2()
                    .border_color(c.border)
                    .child(div().w_full().h(4).bg(col.color))
                    .child(
                      h_flex()
                        .w_full()
                        .px(9)
                        .py(7)
                        .items_center()
                        .border_b_1()
                        .border_color(c.border)
                        .child(div().flex_1().text_size(11).font_bold().text_color(col.color).child(col.label))
                        .child(
                          div()
                            .px(5)
                            .h(18)
                            .flex()
                            .items_center()
                            .bg(c.bg)
                            .border_1()
                            .border_color(c.border)
                            .text_size(10)
                            .font_bold()
                            .text_color(c.fg)
                            .child(`${colTasks.length}`)
                        )
                    )
                    .child(
                      v_flex()
                        .id(`kanban-col-${col.key}`)
                        .flex_1()
                        .min_h(0)
                        .overflow_y_scroll()
                        .p(8)
                        .gap(8)
                        .children(
                          colTasks.length
                            ? colTasks.map((t) => this.renderCard(t, liveAgents, c))
                            : [
                              div()
                                .p(8)
                                .text_size(10)
                                .text_color(c.dim)
                                .child("Kosong"),
                            ]
                        )
                    );
                })
              )
          )
      )
      .child(
        h_flex()
          .w_full()
          .h(32)
          .px(10)
          .items_center()
          .border_t_1()
          .border_color(c.border)
          .child(div().text_size(10).text_color(c.dim).child("Synced with Tasks · data/orchestrator-state.json"))
      );
  }
}
