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
  window,
} from "herdr";
import { PROJECT_ROLE_ORDER, normalizeConfig, normalizeState } from "./model.mjs";

const CONFIG_FILE = `${appHome()}/orchestration.json`;
const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;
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

function fmtResetIn(iso) {
  if (!iso) return "";
  const diffMs = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "reset";
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function quotaColor(pct, c) {
  if (pct >= 50) return c.accent;
  if (pct >= 20) return c.idle;
  return c.blocked;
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
    .when(!opts.disabled, (el) => el.cursor_pointer().hover((s) => s.border_color(c.accent)).on_click(action))
    .bg(opts.disabled ? c.offBg : opts.primary ? c.solid : opts.danger ? c.blocked : c.bg)
    .text_color(opts.disabled ? c.dim : opts.primary ? c.solidFg : opts.danger ? "#FFFFFF" : c.fg)
    .text_size(10)
    .font_bold()
    .border_1()
    .border_color(opts.disabled ? c.border : opts.primary ? c.solid : opts.danger ? c.blocked : c.borderStrong)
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
    this.reconciling = false;
    this.config = normalizeConfig({});
    this.state = {
      ...normalizeState({}),
      engine: { status: "stopped", pid: null, last_reconcile_at: null },
      master: { status: "stopped", address: null },
      approvals: [],
      usage: null,
    };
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
    const [rawCfg, rawSt, rawIssues] = await Promise.all([
      readTextFile(CONFIG_FILE).catch(() => null),
      readTextFile(STATE_FILE).catch(() => null),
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
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const res = await exec("node", [ENGINE_SCRIPT, ...args]);
      if (res.code !== 0) {
        notify({
          title: "ORCH ENGINE ERROR",
          body: res.stderr || res.stdout || "Command failed",
          level: "error",
        });
      }
      await this.load();
    } finally {
      this.reconciling = false;
    }
  }

  trackedAgentMap() {
    const map = new Map();
    if (this.state.master?.address) {
      map.set(this.state.master.address, { projectId: "GLOBAL", role: "master", label: "Yuna · Coordinator" });
    }
    for (const [projectId, ps] of Object.entries(this.state.projects ?? {})) {
      const projLabel = this.config.projects?.[projectId]?.label ?? projectId;
      for (const role of PROJECT_ROLE_ORDER) {
        const addr = ps.agents?.[role]?.address;
        if (addr) {
          map.set(addr, { projectId, role, label: `${projLabel} · ${role}` });
        }
      }
    }
    return map;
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

  renderKpiTile(label, value, color, icon, c, opts = {}) {
    const active = Boolean(opts.active);
    const caption = opts.caption ?? "";
    const onClick = opts.onClick ?? null;
    const borderCol = active && opts.emphasizeBorder ? color : c.border;
    const railCol = active ? color : c.borderStrong;

    return h_flex()
      .flex_1()
      .bg(c.card)
      .border_2()
      .border_color(borderCol)
      .when(Boolean(onClick), (el) =>
        el.cursor_pointer().hover((s) => s.bg(c.hover).border_color(color)).on_click(onClick)
      )
      .child(div().w(4).h_full().bg(railCol))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .px(10)
          .py(9)
          .gap(8)
          .child(
            h_flex()
              .w_full()
              .items_center()
              .gap(7)
              .child(
                h_flex()
                  .w(24)
                  .h(24)
                  .flex_none()
                  .items_center()
                  .justify_center()
                  .bg(c.bg)
                  .border_1()
                  .border_color(active ? color : c.borderStrong)
                  .child(svg(icon).size(13).text_color(active ? color : c.muted))
              )
              .child(div().flex_1().min_w(0).text_size(10.5).font_bold().text_color(c.muted).truncate().child(label))
              .when(Boolean(onClick), (el) =>
                el.child(div().text_size(11).font_bold().text_color(c.dim).child("↗"))
              )
          )
          .child(
            h_flex()
              .w_full()
              .items_end()
              .justify_between()
              .gap(6)
              .child(div().text_size(26).font_bold().text_color(active ? color : c.fg).child(`${value}`))
              .when(Boolean(caption), (el) =>
                el.child(div().text_size(9.5).text_color(active ? color : c.dim).truncate().child(caption))
              )
          )
      );
  }

  renderOverview(c) {
    const liveAgents = agents();
    const trackedMap = this.trackedAgentMap();
    const activeWorkers = liveAgents.filter(
      (a) => trackedMap.has(a.address) && ["working", "starting"].includes(a.status)
    );
    const blockedAgents = liveAgents.filter((a) => a.status === "blocked");
    const tasks = this.allTasks();
    const completed = tasks.filter((t) => ["validated", "stopped"].includes(t.status));
    const pendingApprovals = this.state.approvals.filter((a) => a.status === "pending");
    const inboxCount = blockedAgents.length + pendingApprovals.length;
    const issuesCount = this.issuesSummary.synced ? this.issuesSummary.total : "—";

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
                this.renderKpiTile("ACTIVE", activeWorkers.length, c.working, "icons/agent.svg", c, {
                  active: activeWorkers.length > 0,
                  emphasizeBorder: true,
                  caption: activeWorkers.length > 0 ? "sedang kerja" : "semua idle",
                }),
                this.renderKpiTile("INBOX", inboxCount, c.blocked, "mods/acc-explorer/icons/review.svg", c, {
                  active: inboxCount > 0,
                  emphasizeBorder: true,
                  caption: inboxCount > 0 ? "perlu izin" : "aman",
                  onClick: () => {
                    run("layout.select", { stack: "panel-body", child: "inbox" });
                    run("layout.show", { id: "panel" });
                  },
                }),
              ])
          )
          .child(
            h_flex()
              .w_full()
              .gap(6)
              .children([
                this.renderKpiTile("ISSUES", issuesCount, c.done, "mods/changes/changes.svg", c, {
                  active: this.issuesSummary.synced && this.issuesSummary.total > 0,
                  caption: this.issuesSummary.synced ? "open issue" : "belum sync",
                  onClick: () => {
                    run("layout.select", { stack: "panel-body", child: "issues" });
                    run("layout.show", { id: "panel" });
                  },
                }),
                this.renderKpiTile("DONE", completed.length, c.accent, "mods/acc-explorer/icons/lead.svg", c, {
                  active: completed.length > 0,
                  caption: tasks.length > 0 ? `dari ${tasks.length} task` : "belum ada",
                }),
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
              .child(div().w(4).h_full().bg(tasks.length > 0 ? c.idle : c.borderStrong))
              .child(
                h_flex()
                  .flex_1()
                  .px(10)
                  .py(9)
                  .gap(9)
                  .items_center()
                  .child(
                    h_flex()
                      .w(28)
                      .h(28)
                      .flex_none()
                      .items_center()
                      .justify_center()
                      .bg(c.bg)
                      .border_1()
                      .border_color(tasks.length > 0 ? c.idle : c.borderStrong)
                      .child(svg("mods/acc-explorer/icons/dev.svg").size(14).text_color(tasks.length > 0 ? c.idle : c.muted))
                  )
                  .child(
                    v_flex()
                      .flex_1()
                      .min_w(0)
                      .gap(1)
                      .child(div().text_size(11).font_bold().text_color(c.fg).child("TOTAL TASK"))
                      .child(div().text_size(9.5).text_color(c.dim).truncate().child("pipeline semua project"))
                  )
                  .child(div().text_size(24).font_bold().text_color(tasks.length > 0 ? c.idle : c.fg).child(`${tasks.length}`))
                  .child(
                    div()
                      .px(6)
                      .h(20)
                      .flex()
                      .items_center()
                      .bg(c.bg)
                      .border_1()
                      .border_color(c.borderStrong)
                      .text_size(9)
                      .font_bold()
                      .text_color(c.muted)
                      .child("TASKS ↗")
                  )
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
          .child(sectionHeader("ACTIVE WORKERS", activeWorkers.length, c))
          .children(
            activeWorkers.length
              ? activeWorkers.map((a) => {
                const meta = trackedMap.get(a.address);
                return h_flex()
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
                          .child(meta?.label ?? a.space_name)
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
                  .child(btn("Focus", () => run("agent.focus", { terminal: a.address }), c, { primary: true }));
              })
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
      .child(this.renderUsageCard(c));
  }

  renderUsageCard(c) {
    const usage = this.state.usage;
    const groups = Array.isArray(usage?.groups) ? usage.groups : [];
    const headerRight = usage?.fetched_at
      ? div().text_size(9).text_color(c.dim).child(`AGY · ${fmtTime(usage.fetched_at)}`)
      : null;

    return v_flex()
      .w_full()
      .p(12)
      .gap(8)
      .bg(c.card)
      .border_2()
      .border_color(c.border)
      .child(sectionHeader("MODEL QUOTA (ACCOUNT)", null, c, headerRight))
      .children(
        groups.length
          ? groups.map((g) => {
            const buckets = [...(g.buckets ?? [])].sort((a, b) =>
              a.window === "5h" ? -1 : b.window === "5h" ? 1 : 0
            );
            return v_flex()
              .w_full()
              .p(8)
              .gap(6)
              .bg(c.bg)
              .border_1()
              .border_color(c.border)
              .child(div().text_size(11).font_bold().text_color(c.fg).truncate().child(g.name ?? "Models"))
              .children(
                buckets.map((b) => {
                  const pct = Math.max(0, Math.min(100, Number(b.remaining_pct) || 0));
                  const col = quotaColor(pct, c);
                  const reset = fmtResetIn(b.reset_time);
                  return v_flex()
                    .w_full()
                    .gap(3)
                    .child(
                      h_flex()
                        .w_full()
                        .items_center()
                        .gap(6)
                        .child(div().w(38).text_size(9.5).font_bold().text_color(c.muted).child(b.label ?? "LIMIT"))
                        .child(div().flex_1().text_size(9).text_color(c.dim).child(reset ? `reset ${reset}` : ""))
                        .child(div().text_size(10.5).font_bold().text_color(col).child(`${pct}%`))
                    )
                    .child(
                      h_flex()
                        .w_full()
                        .h(7)
                        .gap(2)
                        .children(
                          Array.from({ length: 20 }, (_, i) => {
                            const filled = pct > i * 5;
                            return div()
                              .flex_1()
                              .h_full()
                              .bg(filled ? col : c.offBg);
                          })
                        )
                    );
                })
              );
          })
          : [
            div()
              .px(8)
              .py(6)
              .bg(c.bg)
              .border_1()
              .border_color(c.border)
              .text_size(10.5)
              .text_color(c.muted)
              .child("N/A · tidak disediakan runtime"),
          ]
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
          .child(btn(this.reconciling ? "..." : "↻", () => this.callEngine(["reconcile"]), c, { disabled: this.reconciling }))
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
