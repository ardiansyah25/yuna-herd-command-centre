import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const APP_HOME = process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
const ISSUES_CONFIG = path.join(APP_HOME, "issues.json");
const DATA_DIR = path.join(APP_HOME, "data");
const ISSUES_STATE = path.join(DATA_DIR, "issues-state.json");

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function resolveToken(proj) {
  if (typeof proj.token === "string" && proj.token.trim()) return proj.token.trim();
  if (typeof proj.tokenEnv === "string" && proj.tokenEnv.trim()) {
    const val = process.env[proj.tokenEnv.trim()];
    if (val && val.trim()) return val.trim();
  }
  return null;
}

async function fetchGitLabIssues(proj, token) {
  const base = (proj.baseUrl || "https://gitlab.com").replace(/\/+$/, "");
  const encodedRepo = encodeURIComponent(proj.repo);
  const url = `${base}/api/v4/projects/${encodedRepo}/issues?state=opened&per_page=30&order_by=updated_at&sort=desc`;
  const headers = { Accept: "application/json" };
  if (token) headers["PRIVATE-TOKEN"] = token;

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`GitLab HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (cek token read_api)" : ""}`);
  }
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("Response GitLab tidak valid");
  return data.map((i) => ({
    id: i.iid,
    title: i.title ?? "",
    state: i.state ?? "opened",
    url: i.web_url ?? "",
    author: i.author?.username ?? i.author?.name ?? "",
    labels: Array.isArray(i.labels) ? i.labels : [],
    updated_at: i.updated_at ?? null,
  }));
}

async function fetchGitHubIssues(proj, token) {
  const base = (proj.baseUrl || "https://api.github.com").replace(/\/+$/, "");
  const url = `${base}/repos/${proj.repo}/issues?state=open&per_page=30&sort=updated&direction=desc`;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "herdr-ai-command-center",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`GitHub HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (cek token repo)" : ""}`);
  }
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("Response GitHub tidak valid");
  // Exclude pull requests from GitHub /issues endpoint
  return data
    .filter((i) => !i.pull_request)
    .map((i) => ({
      id: i.number,
      title: i.title ?? "",
      state: i.state ?? "open",
      url: i.html_url ?? "",
      author: i.user?.login ?? "",
      labels: Array.isArray(i.labels) ? i.labels.map((l) => (typeof l === "string" ? l : l.name)) : [],
      updated_at: i.updated_at ?? null,
    }));
}

async function syncAll() {
  const cfg = readJsonSafe(ISSUES_CONFIG, { version: 1, projects: {} });
  const projects = {};

  for (const [id, proj] of Object.entries(cfg.projects ?? {})) {
    const provider = (proj.provider || "gitlab").toLowerCase();
    const token = resolveToken(proj);
    if (!proj.repo) {
      projects[id] = { ok: false, count: null, error: "repo belum diisi di issues.json", provider, repo: "", items: [] };
      continue;
    }
    try {
      const items = provider === "github"
        ? await fetchGitHubIssues(proj, token)
        : await fetchGitLabIssues(proj, token);
      projects[id] = {
        ok: true,
        count: items.length,
        error: null,
        provider,
        repo: proj.repo,
        baseUrl: proj.baseUrl || "",
        items,
      };
    } catch (err) {
      projects[id] = {
        ok: false,
        count: null,
        error: err.message,
        provider,
        repo: proj.repo,
        baseUrl: proj.baseUrl || "",
        items: [],
      };
    }
  }

  const out = { updated_at: Date.now(), projects };
  writeJsonAtomic(ISSUES_STATE, out);
  console.log(JSON.stringify({
    ok: true,
    updated_at: out.updated_at,
    projects: Object.fromEntries(
      Object.entries(projects).map(([k, v]) => [k, { ok: v.ok, count: v.count, error: v.error }])
    ),
  }));
}

syncAll().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err.message }));
  process.exit(1);
});
