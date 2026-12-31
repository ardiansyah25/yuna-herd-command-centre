import assert from "node:assert/strict";
import {
  DEFAULT_ASSIGNMENTS,
  buildLaunchArgv,
  canAutoResume,
  canStopWorker,
  extractLegacyState,
  lifecycleFor,
  normalizeConfig,
  normalizeState,
  parseMachine,
  slugifyProjectId,
  transitionTask,
  worstStatus,
} from "./model.mjs";

const config = normalizeConfig({
  projects: {
    "dashboard-alpha": {
      label: "dashboard-alpha",
      folder: "C:\\laragon\\www\\dashboard-alpha",
      lifecycle: { project_lead: "persistent" },
      runtimeState: { status: "running", space_id: "sp-1" },
    },
  },
});

assert.equal(config.version, 3);
assert.equal("runtimeState" in config.projects["dashboard-alpha"], false);
assert.equal(config.master.runtime, "antigravity");
assert.deepEqual(config.projects["dashboard-alpha"].assignments, DEFAULT_ASSIGNMENTS);
assert.equal("master" in config.projects["dashboard-alpha"].assignments, false);
assert.equal(config.projects["dashboard-alpha"].assignments["project-lead"], "antigravity");
assert.equal(config.projects["dashboard-alpha"].assignments.developer, "antigravity");

const migrated = extractLegacyState({
  projects: {
    "dashboard-alpha": { runtimeState: { status: "stopped", space_id: "sp-1" } },
  },
});
assert.equal(normalizeState(migrated).projects["dashboard-alpha"].space_id, "sp-1");

assert.equal(parseMachine("sp8833a0e9586f54d62f07a474dd67505a"), null);
assert.equal(parseMachine("vps/sp123"), "vps");
assert.equal(parseMachine(null), null);

assert.equal(slugifyProjectId("My App v2!"), "my-app-v2");
assert.deepEqual(buildLaunchArgv({ argv: ["agy"], promptFlag: "-i" }, "hi"), ["agy", "-i", "hi"]);
assert.deepEqual(
  buildLaunchArgv(
    { argv: ["agy"], promptFlag: "-i", modelFlag: "--model", thinkingFlag: "--effort" },
    "hi",
    { model: "gemini-helium-high", thinking: "high" }
  ),
  ["agy", "--model", "gemini-helium-high", "--effort", "high", "-i", "hi"]
);
assert.deepEqual(buildLaunchArgv({ argv: ["codex", "--no-daemon"] }, "hi"), ["codex", "--no-daemon", "hi"]);
assert.deepEqual(buildLaunchArgv({ argv: ["agy"], promptFlag: "-i" }, null), ["agy"]);
assert.equal(worstStatus(["idle", "working", "blocked"]), "blocked");
assert.equal(worstStatus(["stopped", "idle"]), "idle");

assert.equal(lifecycleFor("master", config.projects["dashboard-alpha"]), "persistent");
assert.equal(lifecycleFor("project-lead", config.projects["dashboard-alpha"]), "persistent");
assert.equal(lifecycleFor("project-lead", { lifecycle: { project_lead: "task" } }), "task");
assert.equal(lifecycleFor("developer", config.projects["dashboard-alpha"]), "task");

assert.equal(canStopWorker({ status: "reported", completion_confidence: "high" }), false);
assert.equal(canStopWorker({ status: "validated", completion_confidence: "high" }), true);
assert.equal(canStopWorker({ status: "validated", completion_confidence: "unknown" }), false);

assert.equal(canAutoResume({ status: "unknown", completion_confidence: "unknown" }), false);
assert.equal(canAutoResume({ status: "working", completion_confidence: "high" }), true);
assert.equal(canAutoResume({ status: "working" }), false);

const planned = transitionTask({}, { type: "plan", task_id: "DA-042", prompt: "Fix login" });
assert.equal(planned.status, "planned");
const dispatched = transitionTask(planned, { type: "dispatch", agent: "t-worker" });
assert.equal(dispatched.status, "dispatched");
assert.equal(dispatched.agent_address, "t-worker");
assert.throws(() => transitionTask({ status: "reported" }, { type: "stop" }), /validated/);
assert.throws(
  () => transitionTask({ status: "unknown" }, { type: "validate", actorRole: "project-lead", confidence: "high" }),
  /reported/
);
const reported = transitionTask(dispatched, { type: "report" });
const validated = transitionTask(reported, { type: "validate", actorRole: "project-lead", confidence: "high" });
assert.equal(validated.status, "validated");
assert.equal(validated.validated_by, "project-lead");
assert.equal(transitionTask(validated, { type: "stop" }).status, "stopped");

console.log("orchestrator lifecycle model: ok");
