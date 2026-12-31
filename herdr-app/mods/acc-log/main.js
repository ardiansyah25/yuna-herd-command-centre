import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, readTextFile, window } from "herdr";

const EVENTS_FILE = `${appHome()}/data/orchestrator-events.jsonl`;

function pal() {
  return {
    bg: "#0B0B0F",
    card: "#14141A",
    border: "#3F3F46",
    fg: "#FAFAFA",
    muted: "#A1A1AA",
    dim: "#71717A",
    accent: "#A3E635",
    done: "#22D3EE",
    idle: "#FACC15",
    blocked: "#EF4444",
  };
}

function eventColor(type, c) {
  const t = (type ?? "").toLowerCase();
  if (t.includes("fail") || t.includes("error") || t.includes("stop")) return c.blocked;
  if (t.includes("start") || t.includes("valid") || t.includes("approve")) return c.accent;
  if (t.includes("report") || t.includes("plan")) return c.idle;
  return c.done;
}

export default class AccLog extends View {
  init(_props, cx) {
    this.events = [];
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
    const raw = await readTextFile(EVENTS_FILE).catch(() => null);
    if (!raw) {
      this.events = [];
      return;
    }
    this.events = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-60)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean)
      .reverse();
  }

  render() {
    const c = pal();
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
          .child(div().w(7).h(7).bg(c.done))
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("ACTIVITY LOG"))
          .child(
            div()
              .px(6)
              .h(20)
              .bg(c.card)
              .border_1()
              .border_color(c.border)
              .text_size(10)
              .font_bold()
              .text_color(c.muted)
              .child(`${this.events.length}`)
          )
      )
      .child(
        v_flex()
          .id("acc-log-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .p(10)
          .gap(8)
          .children(
            this.events.length
              ? this.events.map((ev) => {
                const time = ev.ts ? new Date(ev.ts).toTimeString().slice(0, 8) : "--:--:--";
                const col = eventColor(ev.type, c);
                return v_flex()
                  .w_full()
                  .bg(c.card)
                  .border_2()
                  .border_color(c.border)
                  .child(div().w_full().h(3).bg(col))
                  .child(
                    v_flex()
                      .p(9)
                      .gap(3)
                      .child(
                        h_flex()
                          .gap(6)
                          .items_center()
                          .child(div().text_size(9.5).font_bold().text_color(col).child((ev.type ?? "event").toUpperCase()))
                          .child(div().flex_1())
                          .child(div().text_size(9.5).text_color(c.dim).child(time))
                      )
                      .child(div().text_size(11.5).text_color(c.fg).child(ev.message ?? ""))
                      .when(Boolean(ev.project || ev.role || ev.agent), (el) =>
                        el.child(
                          div()
                            .text_size(9.5)
                            .text_color(c.muted)
                            .child([ev.project, ev.role, ev.agent].filter(Boolean).join(" · "))
                        )
                      )
                  );
              })
              : [
                div()
                  .p(12)
                  .bg(c.card)
                  .border_2()
                  .border_color(c.border)
                  .text_size(11)
                  .text_color(c.muted)
                  .child("Belum ada aktivitas tercatat."),
              ]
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
          .child(div().text_size(10).text_color(c.dim).child("data/orchestrator-events.jsonl · Append-only"))
      );
  }
}
