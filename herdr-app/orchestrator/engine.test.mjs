import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  acquireLock,
  appendEvent,
  parseAgyUsage,
  readEvents,
  reconcileState,
  releaseLock,
} from "./engine.mjs";
import { normalizeConfig } from "../mods/orchestrator/model.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-engine-test-"));
try {
  // Singleton lock prevents duplicate engine processes
  const lockFile = path.join(tmpDir, "engine.lock");
  assert.equal(acquireLock(lockFile, process.pid).acquired, true);
  assert.equal(acquireLock(lockFile, 99999999).acquired, false);
  releaseLock(lockFile, process.pid);
  assert.equal(fs.existsSync(lockFile), false);

  // Append-only event log
  const eventsFile = path.join(tmpDir, "events.jsonl");
  appendEvent({ type: "task_planned", project: "p1", role: "developer", task_id: "T-1", message: "first" }, eventsFile);
  appendEvent({ type: "task_dispatched", project: "p1", role: "developer", task_id: "T-1", message: "second" }, eventsFile);
  const events = readEvents(10, eventsFile);
  assert.equal(events.length, 2);
  assert.equal(events[0].message, "second");

  // Reconcile detects live agents and surfaces blocked agent in approvals inbox
  const cfg = normalizeConfig({
    projects: {
      "alpha": {
        label: "alpha",
        folder: "C:\\tmp\\alpha",
        assignments: { master: "antigravity", "project-lead": "antigravity" },
      },
    },
  });
  const terminals = [
    {
      address: "t0",
      name: "master-orchestrator",
      state: "live",
      status: { state: "idle" },
      labels: { "herdr.space": "sp-master" },
    },
    {
      address: "t1",
      name: "alpha-project-lead",
      state: "live",
      status: { state: "blocked" },
      labels: { "herdr.space": "sp1" },
    },
  ];
  const r1 = reconcileState(cfg, {}, terminals, 1000);
  assert.equal(r1.changed, true);
  assert.equal(r1.state.master.address, "t0");
  assert.equal(r1.state.projects.alpha.status, "running");
  assert.equal(r1.state.projects.alpha.agents["project-lead"].address, "t1");
  assert.equal(r1.state.approvals.length, 1);
  assert.equal(r1.state.approvals[0].kind, "blocked_agent");
  assert.equal(r1.state.usage, null);

  // Second reconcile with identical snapshot makes no redundant writes/approvals
  const r2 = reconcileState(cfg, r1.state, terminals, 2000);
  assert.equal(r2.changed, false);
  assert.equal(r2.state.approvals.length, 1);

  // Also matches real hc ls --json shape using `where: "<space> / <tab>"`
  const rWhere = reconcileState(cfg, {}, [
    { address: "t2p", state: "live", status: "done", where: "Master / Master Orchestrator" },
    { address: "t2q", state: "live", status: "working", where: "alpha / Project Lead" },
  ], 3000);
  assert.equal(rWhere.state.master.address, "t2p");
  assert.equal(rWhere.state.master.status, "done");
  assert.equal(rWhere.state.projects.alpha.agents["project-lead"].address, "t2q");
  assert.equal(rWhere.state.projects.alpha.agents["project-lead"].status, "working");

  // Parse real agy usage --json shape and reject malformed input
  const parsedUsage = parseAgyUsage({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.626, reset_time: "2027-01-06T02:21:35Z" },
              { id: "gemini-5h", window: "5h", remaining_fraction: 0.922, reset_time: "2026-12-31T12:29:38Z" },
            ],
          },
        ],
      },
    },
  }, 9999);
  assert.equal(parsedUsage.provider, "antigravity");
  assert.equal(parsedUsage.fetched_at, 9999);
  assert.equal(parsedUsage.groups[0].buckets[0].label, "WEEK");
  assert.equal(parsedUsage.groups[0].buckets[0].remaining_pct, 63);
  assert.equal(parsedUsage.groups[0].buckets[1].label, "5H");
  assert.equal(parsedUsage.groups[0].buckets[1].remaining_pct, 92);
  assert.equal(parseAgyUsage("{bad json"), null);
  assert.equal(parseAgyUsage({ status: "ERROR" }), null);

  // A project-lead sitting inside "Yuna / Yuna" must never be hijacked as master
  const rNoHijack = reconcileState(cfg, {
    master: { address: "t3r", status: "done", persistent: true },
  }, [
    { address: "t3r", name: "alpha-project-lead", state: "live", status: "done", where: "Yuna / Yuna" },
  ], 4000);
  assert.equal(rNoHijack.state.master.address, null);
  assert.equal(rNoHijack.state.master.status, "stopped");
  assert.equal(rNoHijack.state.projects.alpha.agents["project-lead"].address, "t3r");

  console.log("orch-engine tests: ok");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
