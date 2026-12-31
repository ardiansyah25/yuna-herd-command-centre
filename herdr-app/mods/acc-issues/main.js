import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  appHome,
  checking,
  exec,
  hc,
  notify,
  readTextFile,
  theme,
  window,
} from "herdr";

const ISSUES_CONFIG = `${appHome()}/issues.json`;
const ISSUES_STATE = `${appHome()}/data/issues-state.json`;
const ORCH_CONFIG = `${appHome()}/orchestration.json`;
const ORCH_STATE = `${appHome()}/data/orchestrator-state.json`;
const SYNC_SCRIPT = `${appHome()}/orchestrator/issues-sync.mjs`;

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
    blocked: "#EF4444",
    working: "#A3E635",
  };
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
    .text_size(10)
    .font_bold()
    .border_1()
    .border_color(opts.primary ? c.solid : c.borderStrong)
    .hover((s) => s.border_color(c.accent))
    .on_click(action)
    .child(label.toUpperCase());
}

export default class AccIssues extends View {
  init(_props, cx) {
    this.config = { projects: {} };
    this.orchProjects = [];
    this.state = { updated_at: null, projects: {} };
    this.masterAddr = null;
    this.selected = null;
    this.syncing = false;

    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.load();
      cx.notify();
    });

    cx.timer.every(10000, (cx) => {
      if (window()?.visible === false) return;
      this.load().finally(() => cx.notify());
    });
  }

  async load() {
    const [rawCfg, rawSt, rawOrchCfg, rawOrch] = await Promise.all([
      readTextFile(ISSUES_CONFIG).catch(() => null),
      readTextFile(ISSUES_STATE).catch(() => null),
      readTextFile(ORCH_CONFIG).catch(() => null),
      readTextFile(ORCH_STATE).catch(() => null),
    ]);
    try {
      this.config = rawCfg ? JSON.parse(rawCfg) : { projects: {} };
    } catch {
      // Keep last valid
    }
    try {
      const oc = rawOrchCfg ? JSON.parse(rawOrchCfg) : {};
      this.orchProjects = Object.entries(oc?.projects ?? {});
    } catch {
      // Keep last valid
    }
    try {
      this.state = rawSt ? JSON.parse(rawSt) : { updated_at: null, projects: {} };
    } catch {
      // Keep last valid
    }
    try {
      const orch = rawOrch ? JSON.parse(rawOrch) : {};
      this.masterAddr = orch?.master?.status !== "stopped" ? (orch?.master?.address ?? null) : null;
    } catch {
      this.masterAddr = null;
    }
    const ids = [...new Set([
      ...this.orchProjects.map(([id]) => id),
      ...Object.keys(this.config.projects ?? {}),
    ])];
    if (!this.selected || !ids.includes(this.selected)) {
      this.selected = ids[0] ?? null;
    }
  }

  async syncNow(cx) {
    if (this.syncing) return;
    this.syncing = true;
    cx?.notify?.();
    try {
      const res = await exec("node", [SYNC_SCRIPT]);
      await this.load();
      if (res.code !== 0) {
        notify({ title: "ISSUES SYNC GAGAL", body: res.stderr || res.stdout, level: "error" });
      }
    } finally {
      this.syncing = false;
      cx?.notify?.();
    }
  }

  async delegateToMaster(projectId, issue) {
    if (!this.masterAddr) {
      notify({
        title: "MASTER BELUM AKTIF",
        body: "Start Master Orchestrator dulu di panel kiri.",
        level: "warning",
      });
      return;
    }
    const msg = [
      `Tolong delegasikan issue berikut ke Project Lead ${projectId}:`,
      `Issue #${issue.id}: ${issue.title}`,
      issue.url ? `URL: ${issue.url}` : "",
      issue.labels?.length ? `Labels: ${issue.labels.join(", ")}` : "",
      "Gunakan hc run --bg --parent $HC_TERMINAL_ID (bukan invoke_subagent).",
    ].filter(Boolean).join("\n");

    const res = await hc(["send", this.masterAddr, msg]);
    if (res.code === 0) {
      notify({ title: "DELEGATED TO MASTER", body: `#${issue.id} · ${projectId}`, level: "success" });
    } else {
      notify({ title: "GAGAL KIRIM", body: res.stderr || res.stdout, level: "error" });
    }
  }

  render() {
    const c = pal();
    const ids = [...new Set([
      ...this.orchProjects.map(([id]) => id),
      ...Object.keys(this.config.projects ?? {}),
    ])];
    const projId = this.selected;
    const projConfigured = Boolean(projId && this.config.projects?.[projId]?.repo);
    const projState = projId ? (this.state.projects?.[projId] ?? null) : null;
    const items = Array.isArray(projState?.items) ? projState.items : [];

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
          .child(div().flex_1().text_size(12).font_bold().text_color(c.fg).child("ISSUES"))
          .when(projState?.count !== null && projState?.count !== undefined, (el) =>
            el.child(div().text_size(10).text_color(c.muted).child(`${projState.count} open`))
          )
          .child(btn(this.syncing ? "..." : "↻ Sync", (_e, cx) => this.syncNow(cx), c, { primary: !projState }))
      )
      .when(ids.length > 0, (el) =>
        el.child(
          h_flex()
            .w_full()
            .px(8)
            .py(6)
            .gap(4)
            .flex_wrap()
            .bg(c.bg)
            .border_b_1()
            .border_color(c.border)
            .children(
              ids.map((id) =>
                btn(id, () => { this.selected = id; }, c, { primary: id === projId })
              )
            )
        )
      )
      .child(
        v_flex()
          .id("acc-issues-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .p(8)
          .gap(6)
          .when(!projId, (el) =>
            el.child(div().p(8).text_size(11).text_color(c.muted).child("Belum ada repo di issues.json."))
          )
          .when(Boolean(projId && !projConfigured), (el) =>
            el.child(
              v_flex()
                .p(10)
                .gap(4)
                .rounded(0)
                .bg(c.card)
                .border_2()
                .border_color(c.border)
                .child(div().text_size(11).font_bold().text_color(c.fg).child(`Repo ${projId} belum dikonfigurasi`))
                .child(div().text_size(10).text_color(c.muted).child(`Tambahkan entry "${projId}" (provider, baseUrl, repo, token/tokenEnv) di ~/.config/herdr-app/issues.json lalu klik ↻ SYNC.`))
            )
          )
          .when(Boolean(projId && projConfigured && !projState), (el) =>
            el.child(
              v_flex()
                .p(10)
                .gap(4)
                .rounded(0)
                .bg(c.card)
                .border_2()
                .border_color(c.border)
                .child(div().text_size(11).font_medium().text_color(c.fg).child("Belum disinkronkan"))
                .child(div().text_size(10).text_color(c.muted).child("Isi token (opsional untuk repo publik) di issues.json atau env GITLAB_TOKEN / GITHUB_TOKEN, lalu klik ↻ Sync."))
            )
          )
          .when(Boolean(projState && !projState.ok), (el) =>
            el.child(
              v_flex()
                .p(10)
                .gap(4)
                .rounded(0)
                .bg(c.card)
                .border_2()
                .border_color(c.blocked)
                .child(div().text_size(11).font_medium().text_color(c.blocked).child("Gagal mengambil issues"))
                .child(div().text_size(10).text_color(c.fg).child(projState.error ?? "Unknown error"))
                .child(div().text_size(10).text_color(c.muted).child(`Repo: ${projState.repo || "-"} (${projState.provider || "gitlab"})`))
                .child(div().text_size(10).text_color(c.dim).child("Config: ~/.config/herdr-app/issues.json"))
            )
          )
          .when(Boolean(projState?.ok && items.length === 0), (el) =>
            el.child(div().p(10).text_size(11).text_color(c.muted).child("Tidak ada issue open."))
          )
          .children(
            items.map((issue) =>
              v_flex()
                .w_full()
                .p(8)
                .gap(4)
                .rounded(0)
                .bg(c.card)
                .border_2()
                .border_color(c.border)
                .child(
                  h_flex()
                    .w_full()
                    .gap(6)
                    .items_center()
                    .child(div().text_size(10).font_medium().text_color(c.accent).child(`#${issue.id}`))
                    .child(div().flex_1().text_size(11).font_medium().text_color(c.fg).truncate().child(issue.title))
                )
                .child(
                  h_flex()
                    .w_full()
                    .gap(6)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .text_size(10)
                        .text_color(c.muted)
                        .truncate()
                        .child([issue.author, ...(issue.labels ?? []).slice(0, 2)].filter(Boolean).join(" · ") || "open")
                    )
                    .child(btn("Delegate", () => this.delegateToMaster(projId, issue), c, { primary: Boolean(this.masterAddr) }))
                )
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
          .child(
            div()
              .text_size(10)
              .text_color(c.dim)
              .truncate()
              .child(
                projState?.repo
                  ? `${projState.provider} · ${projState.repo}`
                  : "Direct REST API · Real data only"
              )
          )
      );
  }
}
