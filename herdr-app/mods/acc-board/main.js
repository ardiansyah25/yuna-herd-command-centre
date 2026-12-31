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
  theme,
  window,
} from "herdr";
import { PROJECT_ROLE_ORDER, normalizeConfig, normalizeState } from "./model.mjs";

const CONFIG_FILE = `${appHome()}/orchestration.json`;
const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;
const EVENTS_FILE = `${appHome()}/data/orchestrator-events.jsonl`;
const ISSUES_STATE_FILE = `${appHome()}/data/issues-state.json`;
const ENGINE_SCRIPT = `${appHome()}/orchestrator/engine.mjs`;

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

function stageIndex(status) {
  if (status === "planned") return 0;
  if (status === "dispatched" || status === "working") return 1;
  if (status === "reported") return 2;
  if (status === "validated" || status === "stopped") return 3;
  return -1;
}

function fmtTime(ts) {
  if (!ts) return "—";
  try { return new Date(ts).toTimeString().slice(0, 8); } catch { return "—"; }
}

function renderMiniStepper(status, c) {
  const idx = stageIndex(status);
  const stages = [
    ["planned", "PLAN"],
    ["dispatched", "DISPATCH"],
    ["reported", "REPORT"],
    ["validated", "VALID"],
  ];
  return h_flex()
    .w_full()
    .gap(4)
    .children(
      stages.map(([key, label], i) => {
        const done = idx >= i && idx >= 0;
        const active = idx === i;
        return v_flex()
          .flex_1()
          .gap(2)
          .child(div().w_full().h(3).bg(done ? (active && key !== "validated" ? c.idle : c.accent) : c.offBg))
          .child(div().text_size(8).font_bold().text_color(done ? c.fg : c.dim).child(label));
      })
    );
}

function statusColor(status, c) {
  return {
    working: c.working,
    starting: c.done,
    blocked: c.blocked,
    error: c.blocked,
    failed: c.blocked,
    unknown: c.unknown,
    done: c.done,
    validated: c.working,
    stopped: c.offBg,
    idle: c.idle,
    planned: c.idle,
    dispatched: c.done,
    reported: c.unknown,
  }[status] ?? c.offBg;
}

function statusLabel(status) {
  return {
    working: "KERJA",
    starting: "MULAI",
    blocked: "IZIN!",
    error: "ERROR",
    failed: "GAGAL",
    unknown: "CEK!",
    done: "SELESAI",
    validated: "VALID",
    stopped: "NGANGGUR",
    idle: "NUNGGU",
    planned: "RENCANA",
    dispatched: "DIKIRIM",
    reported: "LAPOR",
  }[status] ?? "NGANGGUR";
}

function runtimeIconPath(app) {
  const key = (app ?? "").toLowerCase();
  if (key.includes("anti") || key === "agy") return "icons/antigravity.svg";
  if (key.includes("claude")) return "icons/claude.svg";
  if (key.includes("codex")) return "icons/codex.svg";
  if (key === "pi") return "icons/pi.svg";
  return "icons/agent.svg";
}

function roleIconTile(role, c) {
  if (role === "master") {
    return h_flex()
      .w(28)
      .h(28)
      .flex_none()
      .items_center()
      .justify_center()
      .bg("#0B0B0F")
      .border_1()
      .border_color("#A3E635")
      .overflow_hidden()
      .child(image("mods/acc-explorer/icons/yuna.jpg").size(26));
  }
  const meta = {
    master: { icon: "mods/acc-explorer/icons/master.svg", color: "#A3E635" },
    "project-lead": { icon: "mods/acc-explorer/icons/lead.svg", color: "#FACC15" },
    developer: { icon: "mods/acc-explorer/icons/dev.svg", color: "#38BDF8" },
    reviewer: { icon: "mods/acc-explorer/icons/review.svg", color: "#C084FC" },
    tester: { icon: "mods/acc-explorer/icons/test.svg", color: "#22D3EE" },
  }[role] ?? { icon: "mods/acc-explorer/icons/dev.svg", color: c.muted };

  return h_flex()
    .w(28)
    .h(28)
    .flex_none()
    .items_center()
    .justify_center()
    .bg(c.bg)
    .border_1()
    .border_color(meta.color)
    .text_color(meta.color)
    .child(svg(meta.icon).size(15));
}

function statusBadge(status, c, isPersistent = false) {
  const effective = isPersistent && status === "done" ? "idle" : status;
  const isOff = !effective || effective === "stopped";
  const isDanger = effective === "blocked" || effective === "error" || effective === "failed";
  const col = statusColor(effective, c);
  return h_flex()
    .h(22)
    .px(7)
    .items_center()
    .bg(isOff ? c.offBg : col)
    .border_1()
    .border_color(isOff ? c.borderStrong : "#09090B")
    .text_size(10)
    .font_bold()
    .text_color(isOff ? c.muted : isDanger ? "#FFFFFF" : "#09090B")
    .child(effective === "idle" && isPersistent ? "NUNGGU" : statusLabel(status));
}

function btn(label, action, c, opts = {}) {
  return h_flex()
    .h(26)
    .px(9)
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

function sectionHeader(title, count, c, action = null) {
  return h_flex()
    .w_full()
    .items_center()
    .gap(6)
    .child(div().flex_1().text_size(10).font_bold().text_color(c.muted).child(title))
    .when(count !== null && count !== undefined, (el) =>
      el.child(
        div()
          .px(5)
          .h(16)
          .bg(c.bg)
          .border_1()
          .border_color(c.border)
          .text_size(9)
          .font_bold()
          .text_color(c.fg)
          .child(`${count}`)
      )
    )
    .when(Boolean(action), (el) => el.child(action));
}

export default class AccBoard extends View {
  init(_props, cx) {
    this.tab = "overview";
    this.config = normalizeConfig({});
    this.state = {
      ...normalizeState({}),
      engine: { status: "stopped", pid: null, last_reconcile_at: null },
      master: { status: "stopped", address: null },
      approvals: [],
      usage: null,
    };
    this.events = [];
    this.issuesSummary = { total: null, synced: false };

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
    const [rawCfg, rawSt, rawEv, rawIssues] = await Promise.all([
      readTextFile(CONFIG_FILE).catch(() => null),
      readTextFile(STATE_FILE).catch(() => null),
      readTextFile(EVENTS_FILE).catch(() => null),
      readTextFile(ISSUES_STATE_FILE).catch(() => null),
    ]);
    try {
      this.config = normalizeConfig(rawCfg ? JSON.parse(rawCfg) : {});
    } catch {
      // Keep previous
    }
    try {
      const parsed = rawSt ? JSON.parse(rawSt) : {};
      this.state = {
        ...normalizeState(parsed),
        engine: parsed?.engine ?? { status: "stopped", pid: null },
        master: parsed?.master ?? { status: "stopped", address: null },
        approvals: Array.isArray(parsed?.approvals) ? parsed.approvals : [],
        usage: parsed?.usage ?? null,
      };
    } catch {
      // Keep previous
    }
    if (rawEv) {
      this.events = rawEv
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-40)
        .map((line) => { try { return JSON.parse(line); } catch { return null; } })
        .filter(Boolean)
        .reverse();
    } else {
      this.events = [];
    }
    try {
      const parsedIssues = rawIssues ? JSON.parse(rawIssues) : null;
      const okEntries = Object.values(parsedIssues?.projects ?? {}).filter(
        (p) => p?.ok && typeof p.count === "number"
      );
      this.issuesSummary = okEntries.length
        ? { total: okEntries.reduce((sum, p) => sum + p.count, 0), synced: true }
        : { total: null, synced: false };
    } catch {
      this.issuesSummary = { total: null, synced: false };
    }
  }

  async callEngine(args) {
    const res = await exec("node", [ENGINE_SCRIPT, ...args]);
    if (res.code !== 0) {
      notify({
        title: "ORCH ENGINE ERROR",
        body: res.stderr || res.stdout || "Command failed",
        level: "error",
      });
    }
    await this.load();
  }

  allTasks() {
    const list = [];
    for (const [projectId, ps] of Object.entries(this.state.projects ?? {})) {
      for (const role of PROJECT_ROLE_ORDER) {
        const task = ps.tasks?.[role];
        if (task) list.push({ projectId, role, ...task });
      }
    }
    return list;
  }

  renderKpiTile(label, value, color, icon, c, onClick = null) {
    return v_flex()
      .flex_1()
      .bg(c.card)
      .border_2()
      .border_color(c.border)
      .when(Boolean(onClick), (el) =>
        el.cursor_pointer().hover((s) => s.bg(c.hover).border_color(color)).on_click(onClick)
      )
      .child(div().w_full().h(4).bg(color))
      .child(
        v_flex()
          .p(10)
          .gap(4)
          .child(
            h_flex()
              .items_center()
              .gap(5)
              .child(svg(icon).size(12).text_color(color))
              .child(div().text_size(10).font_bold().text_color(c.dim).child(label))
          )
          .child(div().text_size(22).font_bold().text_color(color).child(`${value}`))
      );
  }

  renderOverview(c) {
    const liveAgents = agents();
    const activeWorkers = liveAgents.filter((a) => ["working", "starting"].includes(a.status));
    const tasks = this.allTasks();
    const completed = tasks.filter((t) => ["validated", "stopped"].includes(t.status));
    const failed = tasks.filter((t) => ["failed", "unknown", "error"].includes(t.status));
    const pendingApprovals = this.state.approvals.filter((a) => a.status === "pending");
    const projectEntries = Object.entries(this.config.projects ?? {});
    const masterStatus = this.state.master?.status ?? "stopped";

    return v_flex()
      .w_full()
      .gap(10)
      .child(
        v_flex()
          .w_full()
          .gap(6)
          .child(
            h_flex()
              .w_full()
              .gap(6)
              .children([
                this.renderKpiTile("ACTIVE", activeWorkers.length, c.working, "icons/agent.svg", c),
                this.renderKpiTile(
                  "INBOX",
                  pendingApprovals.length,
                  pendingApprovals.length ? c.blocked : c.muted,
                  "mods/acc-explorer/icons/review.svg",
                  c,
                  () => {
                    run("layout.select", { stack: "panel-body", child: "inbox" });
                    run("layout.show", { id: "panel" });
                  }
                ),
              ])
          )
          .child(
            h_flex()
              .w_full()
              .gap(6)
              .children([
                this.renderKpiTile(
                  "ISSUES",
                  this.issuesSummary.synced ? this.issuesSummary.total : "—",
                  this.issuesSummary.total > 0 ? c.done : c.muted,
                  "mods/changes/changes.svg",
                  c,
                  () => {
                    run("layout.select", { stack: "panel-body", child: "issues" });
                    run("layout.show", { id: "panel" });
                  }
                ),
                this.renderKpiTile("DONE", completed.length, c.done, "mods/acc-explorer/icons/lead.svg", c),
              ])
          )
          .child(
            h_flex()
              .w_full()
              .bg(c.card)
              .border_2()
              .border_color(c.border)
              .cursor_pointer()
              .hover((s) => s.bg(c.hover).border_color(c.idle))
              .on_click(() => {
                run("layout.select", { stack: "panel-body", child: "tasks" });
                run("layout.show", { id: "panel" });
              })
              .child(div().w(4).bg(c.idle))
              .child(
                h_flex()
                  .flex_1()
                  .px(10)
                  .py(8)
                  .gap(8)
                  .items_center()
                  .child(
                    h_flex()
                      .w(24)
                      .h(24)
                      .items_center()
                      .justify_center()
                      .bg(c.bg)
                      .border_1()
                      .border_color(c.idle)
                      .text_color(c.idle)
                      .child(svg("mods/acc-explorer/icons/dev.svg").size(13))
                  )
                  .child(div().flex_1().text_size(11).font_bold().text_color(c.muted).child("TOTAL TASK"))
                  .child(div().text_size(20).font_bold().text_color(c.idle).child(`${tasks.length}`))
              )
          )
      )
      .child(
        v_flex()
          .w_full()
          .p(12)
          .gap(8)
          .bg(c.card)
          .border_2()
          .border_color(c.border)
          .child(sectionHeader("HIERARCHY PULSE", projectEntries.length + 1, c))
          .child(
            h_flex()
              .w_full()
              .px(10)
              .py(9)
              .gap(8)
              .items_center()
              .bg(c.bg)
              .border_1()
              .border_color(c.border)
              .child(roleIconTile("master", c))
              .child(div().flex_1().text_size(12.5).font_bold().text_color(c.fg).child("Yuna · Project Coordinator"))
              .child(statusBadge(masterStatus, c, true))
          )
          .children(
            projectEntries.map(([id, proj]) => {
              const ps = this.state.projects?.[id] ?? {};
              const isOff = proj.enabled === false;
              const liveRoles = PROJECT_ROLE_ORDER.filter((r) => {
                const st = ps.agents?.[r]?.status;
                return st && st !== "stopped";
              }).length;
              return h_flex()
                .w_full()
                .px(10)
                .py(9)
                .gap(8)
                .items_center()
                .bg(c.bg)
                .border_1()
                .border_color(c.border)
                .child(roleIconTile("project-lead", c))
                .child(div().flex_1().text_size(12.5).font_bold().text_color(isOff ? c.dim : c.fg).truncate().child(proj.label))
                .child(
                  isOff
                    ? div().px(5).h(18).flex().items_center().bg(c.offBg).border_1().border_color(c.borderStrong).text_size(9).font_bold().text_color(c.muted).child("OFF")
                    : div().text_size(11).font_bold().text_color(c.muted).child(`${liveRoles}/4`)
                );
            })
          )
      )
      .child(
        v_flex()
          .w_full()
          .p(12)
          .gap(8)
          .bg(c.card)
          .border_2()
          .border_color(c.border)
          .child(sectionHeader("ACTIVE WORKERS", activeWorkers.length, c))
          .children(
            activeWorkers.length
              ? activeWorkers.map((a) =>
                h_flex()
                  .w_full()
                  .px(10)
                  .py(9)
                  .gap(8)
                  .items_center()
                  .bg(c.bg)
                  .border_2()
                  .border_color(statusColor(a.status, c))
                  .child(
                    h_flex()
                      .w(28)
                      .h(28)
                      .flex_none()
                      .items_center()
                      .justify_center()
                      .bg(c.card)
                      .border_1()
                      .border_color(c.border)
                      .child(svg(runtimeIconPath(a.app ?? a.program?.id)).size(15).text_color(c.fg))
                  )
                  .child(
                    v_flex()
                      .flex_1()
                      .min_w(0)
                      .gap(2)
                      .child(
                        div()
                          .text_size(12.5)
                          .font_bold()
                          .text_color(c.fg)
                          .truncate()
                          .child(a.space_name)
                      )
                      .child(
                        div()
                          .text_size(10.5)
                          .text_color(c.muted)
                          .truncate()
                          .child(`${a.address} · ${a.tab_name}`)
                      )
                  )
                  .child(statusBadge(a.status, c))
                  .child(btn("Intip", () => run("terminal.peek", { terminal: a.address }), c))
                  .child(btn("Focus", () => run("agent.focus", { terminal: a.address }), c, { primary: true }))
              )
              : [
                div()
                  .px(6)
                  .py(8)
                  .bg(c.bg)
                  .border_1()
                  .border_color(c.border)
                  .text_size(11)
                  .text_color(c.muted)
                  .child("Semua worker lagi nganggur."),
              ]
          )
      )
      .child(
        v_flex()
          .w_full()
          .p(12)
          .gap(8)
          .bg(c.card)
          .border_2()
          .border_color(c.border)
          .child(
            sectionHeader(
              "TASK PROGRESS",
              tasks.length,
              c,
              btn("Open Tasks", () => {
                run("layout.select", { stack: "panel-body", child: "tasks" });
                run("layout.show", { id: "panel" });
              }, c)
            )
          )
          .child(
            h_flex()
              .w_full()
              .gap(5)
              .children([
                ["PLAN", tasks.filter((t) => t.status === "planned").length, c.idle],
                ["AKTIF", tasks.filter((t) => ["dispatched", "working"].includes(t.status)).length, c.done],
                ["LAPOR", tasks.filter((t) => t.status === "reported").length, c.unknown],
                ["VALID", completed.length, c.accent],
              ].map(([lbl, val, col]) =>
                h_flex()
                  .flex_1()
                  .px(7)
                  .py(5)
                  .items_center()
                  .justify_between()
                  .bg(c.bg)
                  .border_1()
                  .border_color(c.border)
                  .child(div().text_size(8.5).font_bold().text_color(c.dim).child(lbl))
                  .child(div().text_size(12).font_bold().text_color(col).child(`${val}`))
              ))
          )
          .children(
            tasks.length
              ? tasks.map((t) => {
                const time = t.validated_at ?? t.reported_at ?? t.dispatched_at ?? t.created_at ?? null;
                const live = t.agent_address ? liveAgents.find((a) => a.address === t.agent_address) : null;
                return v_flex()
                  .w_full()
                  .p(9)
                  .gap(6)
                  .bg(c.bg)
                  .border_1()
                  .border_color(t.status === "reported" ? c.idle : c.border)
                  .child(
                    h_flex()
                      .gap(8)
                      .items_center()
                      .child(roleIconTile(t.role, c))
                      .child(
                        v_flex()
                          .flex_1()
                          .min_w(0)
                          .gap(1)
                          .child(div().text_size(12).font_bold().text_color(c.fg).truncate().child(`${t.task_id ?? t.role}`))
                          .child(div().text_size(9.5).text_color(c.muted).truncate().child(`${t.projectId} · ${t.role} · ${fmtTime(time)}`))
                      )
                      .child(statusBadge(t.status, c))
                  )
                  .when(Boolean(t.prompt), (el) =>
                    el.child(div().text_size(10.5).text_color(c.fg).child(t.prompt))
                  )
                  .child(renderMiniStepper(t.status, c))
                  .when(Boolean(live), (el) =>
                    el.child(
                      h_flex()
                        .gap(5)
                        .justify_end()
                        .child(btn("Intip", () => run("terminal.peek", { terminal: live.address }), c))
                        .child(btn("Focus", () => run("agent.focus", { terminal: live.address }), c, { primary: true }))
                    )
                  );
              })
              : [
                div()
                  .px(8)
                  .py(8)
                  .bg(c.bg)
                  .border_1()
                  .border_color(c.border)
                  .text_size(10.5)
                  .text_color(c.muted)
                  .child("Belum ada task tercatat. Klik OPEN TASKS untuk membuat."),
              ]
          )
      )
      .child(
        h_flex()
          .w_full()
          .px(8)
          .py(6)
          .gap(6)
          .items_center()
          .bg(c.card)
          .border_1()
          .border_color(c.border)
          .child(div().text_size(9).font_bold().text_color(c.dim).child("USAGE / QUOTA"))
          .child(div().flex_1())
          .child(
            div()
              .text_size(10)
              .text_color(this.state.usage ? c.fg : c.muted)
              .child(this.state.usage ? JSON.stringify(this.state.usage) : "N/A · tidak disediakan runtime")
          )
      );
  }

  renderInbox(c) {
    const blockedAgents = agents().filter((a) => a.status === "blocked");
    const pending = this.state.approvals.filter((a) => a.status === "pending");

    return v_flex()
      .w_full()
      .gap(8)
      .child(
        v_flex()
          .w_full()
          .p(8)
          .gap(6)
          .bg(c.card)
          .border_2()
          .border_color(blockedAgents.length ? c.blocked : c.border)
          .child(sectionHeader("DECISION INBOX (BLOCKED)", blockedAgents.length, c))
          .children(
            blockedAgents.length
              ? blockedAgents.map((a) =>
                h_flex()
                  .w_full()
                  .px(6)
                  .py(5)
                  .gap(6)
                  .items_center()
                  .bg(c.bg)
                  .border_1()
                  .border_color(c.blocked)
                  .child(
                    h_flex()
                      .w(20)
                      .h(20)
                      .items_center()
                      .justify_center()
                      .bg(c.card)
                      .border_1()
                      .border_color(c.blocked)
                      .child(svg(runtimeIconPath(a.app ?? a.program?.id)).size(12).text_color(c.fg))
                  )
                  .child(div().flex_1().text_size(11).font_bold().text_color(c.fg).truncate().child(`${a.space_name} · ${a.address}`))
                  .child(btn("Focus", () => run("agent.focus", { terminal: a.address }), c, { primary: true }))
              )
              : [div().text_size(11).text_color(c.muted).child("Tidak ada agent yang menunggu izin.")]
          )
      )
      .child(
        v_flex()
          .w_full()
          .p(8)
          .gap(6)
          .bg(c.card)
          .border_2()
          .border_color(c.border)
          .child(sectionHeader("PENDING APPROVALS", pending.length, c))
          .children(
            pending.length
              ? pending.map((item) =>
                v_flex()
                  .w_full()
                  .p(7)
                  .gap(5)
                  .bg(c.bg)
                  .border_2()
                  .border_color(c.idle)
                  .child(div().text_size(11).font_bold().text_color(c.fg).child(item.title ?? item.id))
                  .when(Boolean(item.summary), (el) =>
                    el.child(div().text_size(10).text_color(c.muted).child(item.summary))
                  )
                  .child(
                    h_flex()
                      .gap(5)
                      .justify_end()
                      .when(item.kind === "task_validation", (el) =>
                        el.child(btn("Validate", () => this.callEngine(["validate", item.project, item.role, "high"]), c, { primary: true }))
                      )
                      .child(btn("Approve", () => this.callEngine(["approve", item.id]), c))
                      .child(btn("Reject", () => this.callEngine(["reject", item.id]), c, { danger: true }))
                  )
              )
              : [div().text_size(11).text_color(c.muted).child("Tidak ada approval tertunda.")]
          )
      );
  }

  renderLog(c) {
    return v_flex()
      .w_full()
      .p(8)
      .gap(6)
      .bg(c.card)
      .border_2()
      .border_color(c.border)
      .child(sectionHeader("ACTIVITY LOG (ACTUAL)", this.events.length, c))
      .children(
        this.events.length
          ? this.events.map((ev) => {
            const time = ev.ts ? new Date(ev.ts).toTimeString().slice(0, 8) : "--:--:--";
            return v_flex()
              .w_full()
              .px(6)
              .py(5)
              .gap(2)
              .bg(c.bg)
              .border_1()
              .border_color(c.border)
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(div().text_size(9).text_color(c.dim).child(time))
                  .child(div().text_size(9).font_bold().text_color(c.accent).child((ev.type ?? "event").toUpperCase()))
              )
              .child(div().text_size(10).text_color(c.fg).child(ev.message ?? ""));
          })
          : [div().text_size(11).text_color(c.muted).child("Belum ada aktivitas tercatat.")]
      );
  }

  render() {
    const c = pal();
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
          .child(div().w(7).h(7).bg(engineRunning ? c.working : c.blocked))
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("CONTROL BOARD"))
          .child(btn("↻", () => this.callEngine(["reconcile"]), c))
          .child(btn("Config", () => run("mod.open", { name: "orchestrator" }), c))
      )
      .child(
        v_flex()
          .id("acc-board-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .p(10)
          .gap(10)
          .child(this.renderOverview(c))
      )
      .child(
        h_flex()
          .w_full()
          .h(34)
          .px(10)
          .items_center()
          .border_t_1()
          .border_color(c.border)
          .child(
            div()
              .text_size(10)
              .text_color(c.dim)
              .child(`orch-engine · ${engineRunning ? "RUNNING" : "OFF"} · PID ${this.state.engine?.pid ?? "-"}`)
          )
      );
  }
}
