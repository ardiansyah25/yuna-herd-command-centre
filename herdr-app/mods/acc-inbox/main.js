import { View, div, svg } from "gpui-kit";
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

const STATE_FILE = `${appHome()}/data/orchestrator-state.json`;
const ENGINE_SCRIPT = `${appHome()}/orchestrator/engine.mjs`;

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
    blocked: "#EF4444",
    idle: "#FACC15",
  };
}

function runtimeIconPath(app) {
  const key = (app ?? "").toLowerCase();
  if (key.includes("anti") || key === "agy") return "icons/antigravity.svg";
  if (key.includes("claude")) return "icons/claude.svg";
  if (key.includes("codex")) return "icons/codex.svg";
  if (key === "pi") return "icons/pi.svg";
  return "icons/agent.svg";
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

export default class AccInbox extends View {
  init(_props, cx) {
    this.approvals = [];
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
    const raw = await readTextFile(STATE_FILE).catch(() => null);
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      this.approvals = Array.isArray(parsed?.approvals) ? parsed.approvals : [];
    } catch {
      // Keep last valid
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

  render() {
    const c = pal();
    const blockedAgents = agents().filter((a) => a.status === "blocked");
    const pending = this.approvals.filter((a) => a.status === "pending");
    const total = blockedAgents.length + pending.length;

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
          .child(div().w(7).h(7).bg(total ? c.blocked : c.accent))
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("DECISION INBOX"))
          .when(total > 0, (el) =>
            el.child(
              div()
                .px(6)
                .h(20)
                .bg(c.blocked)
                .text_color("#FFFFFF")
                .text_size(10)
                .font_bold()
                .child(`${total}`)
            )
          )
          .child(btn("↻", () => this.callEngine(["reconcile"]), c))
      )
      .child(
        v_flex()
          .id("acc-inbox-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .p(10)
          .gap(10)
          .child(
            v_flex()
              .w_full()
              .p(12)
              .gap(8)
              .bg(c.card)
              .border_2()
              .border_color(blockedAgents.length ? c.blocked : c.border)
              .child(
                h_flex()
                  .items_center()
                  .child(div().flex_1().text_size(10).font_bold().text_color(c.muted).child("BLOCKED AGENTS"))
                  .child(div().text_size(10).font_bold().text_color(c.fg).child(`${blockedAgents.length}`))
              )
              .children(
                blockedAgents.length
                  ? blockedAgents.map((a) =>
                    h_flex()
                      .w_full()
                      .px(10)
                      .py(9)
                      .gap(8)
                      .items_center()
                      .bg(c.bg)
                      .border_2()
                      .border_color(c.blocked)
                      .child(
                        h_flex()
                          .w(28)
                          .h(28)
                          .items_center()
                          .justify_center()
                          .bg(c.card)
                          .border_1()
                          .border_color(c.blocked)
                          .child(svg(runtimeIconPath(a.app ?? a.program?.id)).size(15).text_color(c.fg))
                      )
                      .child(
                        v_flex()
                          .flex_1()
                          .min_w(0)
                          .gap(2)
                          .child(div().text_size(12.5).font_bold().text_color(c.fg).truncate().child(a.space_name))
                          .child(div().text_size(10).text_color(c.muted).truncate().child(`${a.address} · Menunggu izin`))
                      )
                      .child(btn("Focus", () => run("agent.focus", { terminal: a.address }), c, { primary: true }))
                  )
                  : [div().text_size(11).text_color(c.muted).child("Tidak ada agent yang menunggu izin.")]
              )
          )
          .child(
            v_flex()
              .w_full()
              .p(12)
              .gap(8)
              .bg(c.card)
              .border_2()
              .border_color(pending.length ? c.idle : c.border)
              .child(
                h_flex()
                  .items_center()
                  .child(div().flex_1().text_size(10).font_bold().text_color(c.muted).child("PENDING APPROVALS"))
                  .child(div().text_size(10).font_bold().text_color(c.fg).child(`${pending.length}`))
              )
              .children(
                pending.length
                  ? pending.map((item) =>
                    v_flex()
                      .w_full()
                      .p(10)
                      .gap(6)
                      .bg(c.bg)
                      .border_2()
                      .border_color(c.idle)
                      .child(div().text_size(12).font_bold().text_color(c.fg).child(item.title ?? item.id))
                      .when(Boolean(item.summary), (el) =>
                        el.child(div().text_size(10.5).text_color(c.muted).child(item.summary))
                      )
                      .child(
                        h_flex()
                          .gap(6)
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
          .child(div().text_size(10).text_color(c.dim).child("Actual decisions & approvals only"))
      );
  }
}
