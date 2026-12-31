import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import {
  PROJECT_ROLE_ORDER,
  buildLaunchArgv,
  buildRolePrompt,
  canStopWorker,
  emptyProjectState,
  lifecycleFor,
  normalizeConfig,
  normalizeState,
  parseMachine,
  transitionTask,
} from "../mods/orchestrator/model.mjs";

const DEFAULT_APP_HOME = process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
const CONFIG_FILE = path.join(DEFAULT_APP_HOME, "orchestration.json");
const DATA_DIR = path.join(DEFAULT_APP_HOME, "data");
const STATE_FILE = path.join(DATA_DIR, "orchestrator-state.json");
const EVENTS_FILE = path.join(DATA_DIR, "orchestrator-events.jsonl");
const LOCK_FILE = path.join(DATA_DIR, "orch-engine.lock");

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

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
  ensureDataDir();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

export function appendEvent(event, eventsFile = EVENTS_FILE) {
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  const record = {
    ts: Date.now(),
    type: event.type ?? "info",
    project: event.project ?? null,
    role: event.role ?? null,
    task_id: event.task_id ?? null,
    agent: event.agent ?? null,
    message: event.message ?? "",
  };
  fs.appendFileSync(eventsFile, JSON.stringify(record) + "\n", "utf8");
  return record;
}

export function readEvents(limit = 40, eventsFile = EVENTS_FILE) {
  if (!fs.existsSync(eventsFile)) return [];
  const lines = fs.readFileSync(eventsFile, "utf8").split(/\r?\n/).filter(Boolean);
  return lines.slice(-limit).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean).reverse();
}

export function enrichState(rawState) {
  const base = normalizeState(rawState ?? {});
  return {
    ...base,
    engine: {
      pid: rawState?.engine?.pid ?? null,
      status: rawState?.engine?.status ?? "stopped",
      started_at: rawState?.engine?.started_at ?? null,
      last_reconcile_at: rawState?.engine?.last_reconcile_at ?? null,
      last_snapshot_hash: rawState?.engine?.last_snapshot_hash ?? null,
    },
    approvals: Array.isArray(rawState?.approvals) ? rawState.approvals : [],
    usage: rawState?.usage ?? null, // Real runtime usage only; null when unavailable
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireLock(lockFile = LOCK_FILE, pid = process.pid) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (fs.existsSync(lockFile)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      if (existing.pid && existing.pid !== pid && isPidAlive(existing.pid)) {
        return { acquired: false, ownerPid: existing.pid };
      }
    } catch {
      // Corrupt/stale lock, overwrite safely
    }
  }
  fs.writeFileSync(lockFile, JSON.stringify({ pid, started_at: Date.now() }) + "\n", "utf8");
  return { acquired: true, ownerPid: pid };
}

export function releaseLock(lockFile = LOCK_FILE, pid = process.pid) {
  try {
    if (!fs.existsSync(lockFile)) return;
    const existing = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    if (existing.pid === pid) fs.unlinkSync(lockFile);
  } catch {
    // Ignore cleanup errors
  }
}

function runHc(args, timeoutMs = 15000) {
  try {
    const stdout = execFileSync("hc", args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout: stdout.trim(), stderr: "" };
  } catch (err) {
    return {
      code: typeof err.status === "number" ? err.status : 1,
      stdout: (err.stdout ?? "").toString().trim(),
      stderr: (err.stderr ?? err.message ?? "").toString().trim(),
    };
  }
}

function listLiveTerminals() {
  const res = runHc(["ls", "--json"]);
  if (res.code !== 0) return null;
  try {
    const parsed = JSON.parse(res.stdout);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.terminals)) return parsed.terminals;
    return [];
  } catch {
    return null;
  }
}

function terminalStatus(terminal) {
  if (!terminal) return null;
  if (typeof terminal.status === "string") return terminal.status;
  return terminal.status?.state ?? null;
}

function whereParts(terminal) {
  const w = terminal?.where;
  if (typeof w !== "string" || !w.includes(" / ")) return { space: null, tab: null };
  const idx = w.indexOf(" / ");
  return {
    space: w.slice(0, idx).trim(),
    tab: w.slice(idx + 3).trim(),
  };
}

function isPlainShell(terminal) {
  const prog = (terminal?.agent ?? "").toLowerCase();
  return ["powershell", "powershell.exe", "pwsh", "pwsh.exe", "cmd", "cmd.exe", "bash", "zsh", "sh", "fish", "nu"].includes(prog);
}

function matchRoleTerminal(terminals, projectId, project, ps, role) {
  const savedAddr = ps.agents?.[role]?.address;
  const byAddr = savedAddr && terminals.find((t) => t.address === savedAddr && t.state === "live" && !isPlainShell(t));
  if (byAddr) return byAddr;

  const roleAliases = {
    master: [`${projectId}-master`],
    "project-lead": [`${projectId}-project-lead`, `${projectId}-lead`],
    developer: [`${projectId}-developer-`, `${projectId}-dev-`],
    reviewer: [`${projectId}-reviewer-`, `${projectId}-review-`],
    tester: [`${projectId}-tester-`, `${projectId}-test-`],
  }[role] ?? [`${projectId}-${role}-`];
  const byName = terminals.find((t) => {
    if (t.state !== "live" || isPlainShell(t)) return false;
    if (role === "master" || role === "project-lead") return roleAliases.includes(t.name);
    return roleAliases.some((prefix) => t.name?.startsWith(prefix));
  });
  if (byName) return byName;

  const labelMap = {
    master: "Master Orchestrator",
    "project-lead": "Project Lead",
    developer: "Developer",
    reviewer: "Reviewer",
    tester: "Tester",
  };
  const roleLabel = labelMap[role];
  const byWhere = terminals.find((t) => {
    if (t.state !== "live") return false;
    const { space, tab } = whereParts(t);
    if (!space || !tab) return false;
    const spaceMatches = space.toLowerCase() === (project.label || projectId).toLowerCase()
      || space.toLowerCase() === projectId.toLowerCase();
    return spaceMatches && tab.toLowerCase() === roleLabel.toLowerCase();
  });
  if (byWhere) return byWhere;

  if (ps.space_id) {
    return terminals.find(
      (t) => t.state === "live" && t.labels?.["herdr.space"] === ps.space_id && t.title === roleLabel
    ) ?? null;
  }
  return null;
}

function snapshotSignature(terminals) {
  return terminals
    .filter((t) => t.state === "live")
    .map((t) => `${t.address}:${t.name ?? ""}:${terminalStatus(t) ?? ""}:${t.where ?? ""}:${t.labels?.["herdr.space"] ?? ""}`)
    .sort()
    .join("|");
}

function isProjectRoleTerminal(terminal) {
  const name = (terminal?.name ?? "").toLowerCase();
  if (!name) return false;
  return name.endsWith("-project-lead")
    || name.endsWith("-lead")
    || name.includes("-developer-")
    || name.includes("-dev-")
    || name.includes("-reviewer-")
    || name.includes("-review-")
    || name.includes("-tester-")
    || name.includes("-test-");
}

function matchMasterTerminal(terminals, state) {
  const isCandidate = (t) => t.state === "live" && !isPlainShell(t) && !isProjectRoleTerminal(t);
  const savedAddr = state.master?.address;
  const byAddr = savedAddr && terminals.find((t) => isCandidate(t) && t.address === savedAddr);
  if (byAddr) return byAddr;
  return terminals.find((t) => {
    if (!isCandidate(t)) return false;
    if (t.name === "master-orchestrator" || t.name === "yuna" || t.title === "Master Orchestrator" || t.title === "Yuna") return true;
    const { tab } = whereParts(t);
    return tab?.toLowerCase() === "master orchestrator" || tab?.toLowerCase() === "yuna";
  }) ?? null;
}

export function reconcileState(config, rawState, terminals, now = Date.now()) {
  const state = enrichState(rawState);
  const events = [];
  let changed = false;

  const sig = snapshotSignature(terminals);
  if (state.engine.last_snapshot_hash !== sig) {
    state.engine.last_snapshot_hash = sig;
    changed = true;
  }
  state.engine.last_reconcile_at = now;

  // Global Master Orchestrator (highest tier above all projects)
  const masterTerm = matchMasterTerminal(terminals, state);
  if (masterTerm) {
    const status = terminalStatus(masterTerm) ?? "working";
    const nextMaster = {
      address: masterTerm.address,
      machine: parseMachine(masterTerm.labels?.["herdr.space"]),
      space_id: masterTerm.labels?.["herdr.space"] ?? state.master?.space_id ?? null,
      persistent: true,
      status,
    };
    if (
      state.master?.address !== nextMaster.address
      || state.master?.status !== nextMaster.status
      || state.master?.space_id !== nextMaster.space_id
    ) {
      state.master = nextMaster;
      changed = true;
      events.push({
        type: "master_status",
        role: "master",
        agent: masterTerm.address,
        message: `Global Master Orchestrator aktif (${masterTerm.address}, ${status})`,
      });
    }
  } else if (state.master?.status !== "stopped" || state.master?.address !== null) {
    const prevAddr = state.master?.address ?? null;
    state.master = {
      address: null,
      machine: null,
      space_id: null,
      persistent: true,
      status: "stopped",
    };
    changed = true;
    events.push({
      type: "master_stopped",
      role: "master",
      agent: prevAddr,
      message: "Global Master Orchestrator tidak lagi aktif",
    });
  }

  for (const [id, project] of Object.entries(config.projects ?? {})) {
    if (!state.projects[id]) {
      state.projects[id] = emptyProjectState();
      changed = true;
    }
    const ps = state.projects[id];
    let liveCount = 0;

    for (const role of PROJECT_ROLE_ORDER) {
      const t = matchRoleTerminal(terminals, id, project, ps, role);
      if (t) {
        liveCount += 1;
        const status = terminalStatus(t) ?? "working";
        const prev = ps.agents[role];
        const nextEntry = {
          address: t.address,
          machine: parseMachine(t.labels?.["herdr.space"]),
          persistent: lifecycleFor(role, project) === "persistent",
          status,
        };
        if (
          !prev
          || prev.address !== nextEntry.address
          || prev.status !== nextEntry.status
          || prev.machine !== nextEntry.machine
        ) {
          ps.agents[role] = nextEntry;
          changed = true;
          if (!prev || prev.address !== nextEntry.address) {
            events.push({
              type: "agent_detected",
              project: id,
              role,
              agent: t.address,
              message: `${role} terdeteksi aktif (${t.address})`,
            });
          } else if (prev.status !== status) {
            events.push({
              type: "agent_status",
              project: id,
              role,
              agent: t.address,
              message: `${role} status: ${prev.status ?? "-"} → ${status}`,
            });
          }
          // Surface native blocked agents into Decision Inbox automatically (deduplicated)
          if (status === "blocked") {
            const exists = state.approvals.some(
              (a) => a.status === "pending" && a.kind === "blocked_agent" && a.agent === t.address
            );
            if (!exists) {
              state.approvals.push({
                id: `blk-${t.address}-${now}`,
                kind: "blocked_agent",
                status: "pending",
                project: id,
                role,
                agent: t.address,
                task_id: ps.tasks?.[role]?.task_id ?? null,
                title: `${project.label} · ${role} menunggu keputusan/izin`,
                created_at: now,
              });
              changed = true;
            }
          }
        }
        if (t.labels?.["herdr.space"] && !ps.space_id) {
          ps.space_id = t.labels["herdr.space"];
          changed = true;
        }
      } else {
        const prev = ps.agents[role];
        if (prev?.status && prev.status !== "stopped") {
          ps.agents[role] = { ...prev, status: "stopped" };
          changed = true;
          events.push({
            type: "agent_stopped",
            project: id,
            role,
            agent: prev.address ?? null,
            message: `${role} tidak lagi aktif`,
          });
        }
        const task = ps.tasks?.[role];
        if (task?.status === "validated") {
          ps.tasks[role] = transitionTask(task, { type: "stop", at: now });
          changed = true;
          events.push({
            type: "task_stopped",
            project: id,
            role,
            task_id: task.task_id ?? null,
            message: `Task ${task.task_id ?? "-"} selesai & worker berhenti`,
          });
        }
      }
    }

    const nextProjStatus = liveCount > 0
      ? "running"
      : ps.status === "starting" && now - (ps.started_at ?? now) <= 15000
        ? "starting"
        : ps.status === "starting"
          ? "unknown"
          : ps.status === "unknown"
            ? "unknown"
            : "stopped";

    if (ps.status !== nextProjStatus) {
      ps.status = nextProjStatus;
      if (nextProjStatus === "unknown") ps.completion_confidence = "unknown";
      changed = true;
      events.push({
        type: "project_status",
        project: id,
        message: `Project ${project.label} status: ${nextProjStatus}`,
      });
    }
  }

  return { state, events, changed };
}

function loadConfigAndState() {
  const config = normalizeConfig(readJsonSafe(CONFIG_FILE, {}));
  const state = enrichState(readJsonSafe(STATE_FILE, {}));
  return { config, state };
}

function saveState(state) {
  writeJsonAtomic(STATE_FILE, state);
}

function spawnedAddress(res) {
  try {
    return JSON.parse(res.stdout)?.address ?? null;
  } catch {
    return null;
  }
}

const USAGE_REFRESH_MS = 120000;

export function parseAgyUsage(rawJson, fetchedAt = Date.now()) {
  try {
    const parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
    if (parsed?.status !== "SUCCESS") return null;
    const rawGroups = parsed?.command?.data?.groups;
    if (!Array.isArray(rawGroups) || rawGroups.length === 0) return null;
    const groups = rawGroups
      .map((g) => {
        const buckets = (Array.isArray(g?.buckets) ? g.buckets : [])
          .filter((b) => typeof b?.remaining_fraction === "number")
          .map((b) => ({
            id: b.id ?? "",
            label: b.window === "5h" ? "5H" : b.window === "weekly" ? "WEEK" : (b.name ?? b.window ?? "LIMIT").toUpperCase(),
            window: b.window ?? null,
            remaining_pct: Math.max(0, Math.min(100, Math.round(b.remaining_fraction * 100))),
            reset_time: b.reset_time ?? null,
          }));
        if (!buckets.length) return null;
        return {
          name: g.name ?? "Models",
          buckets,
        };
      })
      .filter(Boolean);
    if (!groups.length) return null;
    return {
      provider: "antigravity",
      fetched_at: fetchedAt,
      groups,
    };
  } catch {
    return null;
  }
}

function fetchAgyUsage(timeoutMs = 15000) {
  try {
    const stdout = execFileSync("agy", ["usage", "--json"], {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseAgyUsage(stdout.trim());
  } catch {
    return null;
  }
}

async function cmdReconcile() {
  const { config, state } = loadConfigAndState();
  const terminals = listLiveTerminals();
  if (!terminals) {
    console.log(JSON.stringify({ ok: false, error: "hc ls unavailable" }));
    return;
  }
  const result = reconcileState(config, state, terminals);
  const usage = fetchAgyUsage();
  let usageUpdated = false;
  if (usage) {
    result.state.usage = usage;
    usageUpdated = true;
  }
  if (result.changed || usageUpdated) saveState(result.state);
  for (const ev of result.events) appendEvent(ev);
  console.log(JSON.stringify({ ok: true, changed: result.changed, usageUpdated, events: result.events.length, live: terminals.length }));
}

const leadSpawnAttempts = new Map();
const LEAD_SPAWN_COOLDOWN_MS = 30000;

function maybeAutoSpawnPersistentLeads(config, state, terminals) {
  const masterAddr = state.master?.address;
  const masterLive = masterAddr && terminals.some((t) => t.address === masterAddr && t.state === "live" && !isPlainShell(t));
  if (!masterLive) return false;

  let spawnedAny = false;
  const now = Date.now();
  for (const [id, project] of Object.entries(config.projects ?? {})) {
    if (project.enabled === false) continue;
    if (lifecycleFor("project-lead", project) !== "persistent") continue;
    const ps = state.projects[id] ?? (state.projects[id] = emptyProjectState());
    const existing = matchRoleTerminal(terminals, id, project, ps, "project-lead");
    if (existing) continue;

    const lastTry = leadSpawnAttempts.get(id) ?? 0;
    if (now - lastTry < LEAD_SPAWN_COOLDOWN_MS) continue;
    leadSpawnAttempts.set(id, now);

    const runtimeId = project.assignments?.["project-lead"] ?? "antigravity";
    const runtime = config.runtimes?.[runtimeId];
    if (!runtime) continue;

    const leadPrompt = [
      buildRolePrompt("project-lead", project, null, config.roles?.["project-lead"]),
      `Global Coordinator: Yuna (terminal address: ${masterAddr}). Report outcomes and blockers using: hc send ${masterAddr} "<report>".`,
    ].join("\n");
    const args = [
      "run", "--bg", "--json", "--outlive-parent", "--parent", masterAddr,
      "--name", `${id}-project-lead`,
      "--cwd", project.folder,
      ...(ps.space_id ? ["--label", `herdr.space=${ps.space_id}`] : []),
      "--",
      ...buildLaunchArgv(runtime, leadPrompt, project.profiles?.["project-lead"]),
    ];
    const res = runHc(args);
    if (res.code === 0) {
      const address = spawnedAddress(res) ?? null;
      if (address) {
        ps.agents["project-lead"] = {
          address,
          machine: null,
          persistent: true,
          status: "starting",
        };
        ps.status = "running";
        spawnedAny = true;
        appendEvent({
          type: "lead_auto_started",
          project: id,
          role: "project-lead",
          agent: address,
          message: `Auto-started persistent Project Lead (${address}) under Master ${masterAddr}`,
        });
      }
    } else {
      appendEvent({
        type: "lead_auto_start_failed",
        project: id,
        role: "project-lead",
        message: res.stderr || res.stdout || "failed to spawn Project Lead",
      });
    }
  }
  return spawnedAny;
}

function cmdWatch(intervalMs = 5000) {
  const lock = acquireLock(LOCK_FILE, process.pid);
  if (!lock.acquired) {
    console.log(JSON.stringify({ ok: false, error: "engine_already_running", pid: lock.ownerPid }));
    process.exit(0);
  }

  const cleanup = () => {
    try {
      const { state } = loadConfigAndState();
      state.engine.status = "stopped";
      state.engine.pid = null;
      saveState(state);
      appendEvent({ type: "engine_stopped", message: `orch-engine stopped (pid ${process.pid})` });
    } catch {
      // Ignore shutdown write errors
    }
    releaseLock(LOCK_FILE, process.pid);
    process.exit(0);
  };

  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
  process.on("exit", () => releaseLock(LOCK_FILE, process.pid));

  const initial = loadConfigAndState();
  initial.state.engine.status = "running";
  initial.state.engine.pid = process.pid;
  initial.state.engine.started_at = Date.now();
  saveState(initial.state);
  appendEvent({ type: "engine_started", message: `orch-engine started (pid ${process.pid}, interval ${intervalMs}ms)` });

  let lastUsageFetchAt = 0;

  const tick = () => {
    const { config, state } = loadConfigAndState();
    const terminals = listLiveTerminals();
    if (!terminals) return;
    state.engine.status = "running";
    state.engine.pid = process.pid;
    const result = reconcileState(config, state, terminals);
    const spawned = maybeAutoSpawnPersistentLeads(config, result.state, terminals);
    let usageUpdated = false;
    const now = Date.now();
    if (now - lastUsageFetchAt >= USAGE_REFRESH_MS) {
      lastUsageFetchAt = now;
      const usage = fetchAgyUsage();
      if (usage) {
        result.state.usage = usage;
        usageUpdated = true;
      }
    }
    if (result.changed || spawned || usageUpdated) saveState(result.state);
    for (const ev of result.events) appendEvent(ev);
  };

  tick();
  setInterval(tick, Math.max(2000, Number(intervalMs) || 5000));
}

function cmdPlanTask(projectId, role, taskId, prompt) {
  const { config, state } = loadConfigAndState();
  const project = config.projects[projectId];
  if (!project) throw new Error(`project not found: ${projectId}`);
  if (!["developer", "reviewer", "tester"].includes(role)) throw new Error(`invalid worker role: ${role}`);
  const ps = state.projects[projectId] ?? (state.projects[projectId] = emptyProjectState());
  ps.tasks[role] = transitionTask({}, { type: "plan", task_id: taskId, prompt });
  saveState(state);
  appendEvent({ type: "task_planned", project: projectId, role, task_id: taskId, message: `Planned ${taskId}: ${prompt}` });
  console.log(JSON.stringify({ ok: true, task: ps.tasks[role] }));
}

function cmdDispatch(projectId, role) {
  const { config, state } = loadConfigAndState();
  const project = config.projects[projectId];
  if (!project) throw new Error(`project not found: ${projectId}`);
  const ps = state.projects[projectId] ?? (state.projects[projectId] = emptyProjectState());
  const task = ps.tasks[role];
  if (!task || task.status !== "planned") throw new Error("planned task required before dispatch");
  const lead = ps.agents?.["project-lead"];
  if (!lead?.address) throw new Error("project-lead not running");
  const runtimeId = project.assignments?.[role] ?? "antigravity";
  const runtime = config.runtimes[runtimeId];
  if (!runtime) throw new Error(`runtime not found: ${runtimeId}`);

  const args = [
    "run", "--bg", "--json", "--parent", lead.address,
    "--name", `${projectId}-${role}-${task.task_id ?? "task"}`,
    "--cwd", project.folder,
    ...(ps.space_id ? ["--label", `herdr.space=${ps.space_id}`] : []),
    "--",
    ...buildLaunchArgv(
      runtime,
      buildRolePrompt(role, project, task, config.roles[role]),
      project.profiles?.[role]
    ),
  ];
  const res = runHc(args);
  if (res.code !== 0) throw new Error(res.stderr || res.stdout || "dispatch failed");
  const address = spawnedAddress(res) ?? "unknown";
  ps.tasks[role] = transitionTask(task, { type: "dispatch", agent: address });
  ps.agents[role] = { address, machine: null, persistent: false, status: "working" };
  saveState(state);
  appendEvent({ type: "task_dispatched", project: projectId, role, task_id: task.task_id, agent: address, message: `Dispatched ${task.task_id} to ${address} (${runtime.label})` });
  console.log(JSON.stringify({ ok: true, address, task: ps.tasks[role] }));
}

function cmdMarkReported(projectId, role, summary = "") {
  const { config, state } = loadConfigAndState();
  const project = config.projects[projectId];
  if (!project) throw new Error(`project not found: ${projectId}`);
  const ps = state.projects[projectId];
  const task = ps?.tasks?.[role];
  if (!task) throw new Error("task not found");
  ps.tasks[role] = transitionTask(task, { type: "report" });
  state.approvals.push({
    id: `val-${projectId}-${role}-${Date.now()}`,
    kind: "task_validation",
    status: "pending",
    project: projectId,
    role,
    agent: ps.agents?.[role]?.address ?? null,
    task_id: task.task_id ?? null,
    title: `Validasi hasil ${role} · ${task.task_id ?? "-"}`,
    summary,
    created_at: Date.now(),
  });
  saveState(state);
  appendEvent({ type: "task_reported", project: projectId, role, task_id: task.task_id, message: summary || `${role} melaporkan hasil ${task.task_id}` });
  console.log(JSON.stringify({ ok: true, task: ps.tasks[role] }));
}

function cmdValidate(projectId, role, confidence = "high") {
  const { config, state } = loadConfigAndState();
  const project = config.projects[projectId];
  if (!project) throw new Error(`project not found: ${projectId}`);
  const ps = state.projects[projectId];
  const task = ps?.tasks?.[role];
  if (!task) throw new Error("task not found");
  ps.tasks[role] = transitionTask(task, { type: "validate", actorRole: "project-lead", confidence });
  for (const a of state.approvals) {
    if (a.status === "pending" && a.project === projectId && a.role === role && a.kind === "task_validation") {
      a.status = "approved";
      a.resolved_at = Date.now();
    }
  }
  saveState(state);
  if (config.policies.stopWorkersAfterValidation && ps.agents?.[role]?.address) {
    runHc(["kill", ps.agents[role].address]);
  }
  appendEvent({ type: "task_validated", project: projectId, role, task_id: task.task_id, message: `Validated ${task.task_id} (${confidence})` });
  console.log(JSON.stringify({ ok: true, task: ps.tasks[role] }));
}

function cmdResolveApproval(approvalId, decision, note = "") {
  const { state } = loadConfigAndState();
  const item = state.approvals.find((a) => a.id === approvalId);
  if (!item) throw new Error(`approval not found: ${approvalId}`);
  item.status = decision;
  item.note = note;
  item.resolved_at = Date.now();
  saveState(state);
  appendEvent({
    type: `approval_${decision}`,
    project: item.project,
    role: item.role,
    task_id: item.task_id,
    agent: item.agent,
    message: `${item.title} → ${decision}${note ? `: ${note}` : ""}`,
  });
  console.log(JSON.stringify({ ok: true, approval: item }));
}

function cmdStop(projectId, role) {
  const { config, state } = loadConfigAndState();
  const ps = state.projects[projectId];
  const agent = ps?.agents?.[role];
  if (!agent?.address) throw new Error("agent not found");
  if (!["master", "project-lead"].includes(role) && !canStopWorker(ps.tasks?.[role])) {
    throw new Error("worker must be validated before stop");
  }
  runHc(["kill", agent.address]);
  appendEvent({ type: "stop_requested", project: projectId, role, agent: agent.address, message: `Stop requested for ${role} (${agent.address})` });
  console.log(JSON.stringify({ ok: true, stopped: agent.address }));
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isCli) {
  const [cmd = "status", ...rest] = process.argv.slice(2);
  try {
    if (cmd === "status") {
      const { config, state } = loadConfigAndState();
      console.log(JSON.stringify({ config, state, events: readEvents(15) }, null, 2));
    } else if (cmd === "reconcile") {
      await cmdReconcile();
    } else if (cmd === "watch") {
      cmdWatch(rest[0]);
    } else if (cmd === "plan-task") {
      cmdPlanTask(rest[0], rest[1], rest[2], rest.slice(3).join(" "));
    } else if (cmd === "dispatch") {
      cmdDispatch(rest[0], rest[1]);
    } else if (cmd === "mark-reported") {
      cmdMarkReported(rest[0], rest[1], rest.slice(2).join(" "));
    } else if (cmd === "validate") {
      cmdValidate(rest[0], rest[1], rest[2] || "high");
    } else if (cmd === "approve") {
      cmdResolveApproval(rest[0], "approved", rest.slice(1).join(" "));
    } else if (cmd === "reject") {
      cmdResolveApproval(rest[0], "rejected", rest.slice(1).join(" "));
    } else if (cmd === "stop") {
      cmdStop(rest[0], rest[1]);
    } else if (cmd === "activity") {
      console.log(JSON.stringify(readEvents(Number(rest[0]) || 40), null, 2));
    } else {
      console.error(JSON.stringify({ ok: false, error: `unknown command: ${cmd}` }));
      process.exit(1);
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }
}
