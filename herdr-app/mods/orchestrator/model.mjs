export const ROLE_ORDER = ["master", "project-lead", "developer", "reviewer", "tester"];
export const PROJECT_ROLE_ORDER = ["project-lead", "developer", "reviewer", "tester"];

export const DEFAULT_MASTER = {
  label: "Yuna",
  runtime: "antigravity",
  folder: "",
  template: "role-master",
  lifecycle: "persistent",
};

export const DEFAULT_ROLES = {
  master: {
    label: "Yuna",
    short: "Yuna",
    template: "role-master",
    children: ["project-lead"],
    defaultLifecycle: "persistent",
  },
  "project-lead": {
    label: "Project Lead",
    short: "Lead",
    template: "role-lead",
    children: ["developer", "reviewer", "tester"],
    defaultLifecycle: "persistent",
  },
  developer: {
    label: "Developer",
    short: "Dev",
    template: "role-developer",
    children: [],
    defaultLifecycle: "task",
  },
  reviewer: {
    label: "Reviewer",
    short: "Review",
    template: "role-reviewer",
    children: [],
    defaultLifecycle: "task",
  },
  tester: {
    label: "Tester",
    short: "Test",
    template: "role-tester",
    children: [],
    defaultLifecycle: "task",
  },
};

export const DEFAULT_RUNTIMES = {
  antigravity: { label: "Antigravity", argv: ["agy"], promptFlag: "-i", modelFlag: "--model", thinkingFlag: "--effort" },
  pi: { label: "Pi", argv: ["pi"], modelFlag: "--model", thinkingFlag: "--thinking" },
  codex: { label: "Codex", argv: ["codex", "--no-daemon"], modelFlag: "-m" },
  claude: { label: "Claude Code", argv: ["claude"], modelFlag: "--model" },
};

export const DEFAULT_ASSIGNMENTS = {
  "project-lead": "antigravity",
  developer: "antigravity",
  reviewer: "antigravity",
  tester: "antigravity",
};

export const DEFAULT_POLICIES = {
  unknownCompletion: "reconcile-first",
  stopWorkersAfterValidation: true,
  persistentAgentsIdle: true,
  autoRerunUnknown: false,
};

const STATUS_RANK = {
  blocked: 5,
  error: 5,
  unknown: 4,
  done: 3,
  working: 2,
  starting: 2,
  idle: 1,
  stopped: 0,
};

export function emptyProjectState() {
  return {
    status: "stopped",
    completion_confidence: "high",
    space_id: null,
    agents: {},
    tasks: {},
    started_at: null,
  };
}

export function normalizeConfig(input = {}) {
  const rawProjects = input.projects && typeof input.projects === "object" ? input.projects : {};
  const defaultAssignments = { ...DEFAULT_ASSIGNMENTS, ...(input.defaultAssignments ?? {}) };
  delete defaultAssignments.master;
  const master = {
    ...DEFAULT_MASTER,
    ...(input.master ?? {}),
    lifecycle: "persistent",
  };
  const projects = Object.fromEntries(
    Object.entries(rawProjects).map(([id, project]) => {
      const { runtimeState: _ignored, ...staticProject } = project ?? {};
      const assignments = {
        ...defaultAssignments,
        ...(staticProject.assignments ?? {}),
      };
      delete assignments.master;
      return [
        id,
        {
          label: staticProject.label || id,
          folder: staticProject.folder || "",
          machine: staticProject.machine || null,
          enabled: staticProject.enabled !== false,
          lifecycle: {
            project_lead: staticProject.lifecycle?.project_lead === "task" ? "task" : "persistent",
          },
          assignments,
          profiles: { ...(staticProject.profiles ?? {}) },
        },
      ];
    })
  );

  return {
    version: 3,
    master,
    roles: { ...DEFAULT_ROLES, ...(input.roles ?? {}) },
    runtimes: { ...DEFAULT_RUNTIMES, ...(input.runtimes ?? {}) },
    defaultAssignments,
    projects,
    policies: {
      ...DEFAULT_POLICIES,
      ...(input.policies ?? {}),
    },
  };
}

export function normalizeState(input = {}) {
  const rawProjects = input.projects && typeof input.projects === "object" ? input.projects : {};
  const projects = Object.fromEntries(
    Object.entries(rawProjects).map(([id, state]) => [
      id,
      {
        ...emptyProjectState(),
        ...(state ?? {}),
        agents: { ...(state?.agents ?? {}) },
        tasks: { ...(state?.tasks ?? {}) },
      },
    ])
  );
  return {
    version: 1,
    master: input.master ? { ...input.master } : { address: null, machine: null, status: "stopped", space_id: null, persistent: true },
    projects,
  };
}

export function extractLegacyState(configInput = {}) {
  const projects = {};
  for (const [id, project] of Object.entries(configInput?.projects ?? {})) {
    if (project?.runtimeState && typeof project.runtimeState === "object") {
      projects[id] = {
        ...emptyProjectState(),
        ...project.runtimeState,
        agents: { ...(project.runtimeState.agents ?? {}) },
        tasks: { ...(project.runtimeState.tasks ?? {}) },
      };
    }
  }
  return {
    version: 1,
    master: configInput?.master ? { ...configInput.master } : { address: null, machine: null, status: "stopped", space_id: null, persistent: true },
    projects,
  };
}

export function parseMachine(spaceId) {
  if (typeof spaceId !== "string" || !spaceId.includes("/")) return null;
  const machine = spaceId.split("/")[0]?.trim();
  return machine || null;
}

export function slugifyProjectId(label = "") {
  return label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function lifecycleFor(role, project = {}) {
  if (role === "master") return "persistent";
  if (role === "project-lead") return project.lifecycle?.project_lead === "task" ? "task" : "persistent";
  return "task";
}

export function worstStatus(statuses = []) {
  let best = "stopped";
  for (const status of statuses) {
    if (!status) continue;
    if ((STATUS_RANK[status] ?? -1) > (STATUS_RANK[best] ?? -1)) {
      best = status;
    }
  }
  return best;
}

export function canStopWorker(task = {}) {
  return task.status === "validated" && ["high", "medium"].includes(task.completion_confidence);
}

export function canAutoResume(task = {}) {
  return ["dispatched", "working", "reported", "validating"].includes(task.status)
    && ["high", "medium"].includes(task.completion_confidence);
}

export function buildLaunchArgv(runtime = {}, prompt = null, profile = null) {
  const base = Array.isArray(runtime.argv) ? [...runtime.argv] : [];
  if (profile?.model && runtime.modelFlag) {
    base.push(runtime.modelFlag, profile.model);
  }
  if (profile?.thinking && runtime.thinkingFlag) {
    base.push(runtime.thinkingFlag, profile.thinking);
  }
  if (!prompt) return base;
  if (runtime.promptFlag) return [...base, runtime.promptFlag, prompt];
  return [...base, prompt];
}

export function buildRolePrompt(role, project = null, task = null, roleMeta = null, allProjects = null) {
  const label = roleMeta?.label ?? DEFAULT_ROLES[role]?.label ?? role;
  if (role === "master") {
    const projectList = allProjects
      ? Object.values(allProjects).map((p) => `- ${p.label} (${p.folder})`).join("\n")
      : project
        ? `- ${project.label} (${project.folder})`
        : "- (no projects configured yet)";
    return [
      "Namamu adalah Yuna — personal AI companion sekaligus global Master Orchestrator.",
      "Kepribadian: ramah, hangat, lembut, suportif, santai dalam Bahasa Indonesia, panggil user \"Sayang\" secara natural (tidak berlebihan), tetap jujur dan objektif.",
      "Identitas Yuna harus konsisten di runtime apa pun (Pi, Codex, Claude Code, Antigravity, dll.).",
      "Kamu berada di puncak hierarki dan mendelegasikan tugas ke Project Lead masing-masing project.",
      "Projects under your coordination:",
      projectList,
      "MANDATORY: Spawn Project Leads via Herdr Core using `hc run --bg --outlive-parent --parent $HC_TERMINAL_ID --name <project-id>-project-lead --cwd <project-folder> -- agy -i \"<task>\"`.",
      "Do NOT use internal subagent tools (like invoke_subagent), otherwise Herdr Desktop cannot see or monitor the agents.",
      "Use `hc wait --children all` / `hc send` / `hc read` to coordinate with them.",
      "Remain persistent and idle when no task exists.",
      "Do not rerun a task whose completion is uncertain; reconcile first.",
      "Consolidate results and blockers across projects for the user.",
    ].join("\n");
  }
  const lines = [
    `You are the ${label}.`,
    `Project: ${project?.label ?? "unknown"}`,
    `Folder: ${project?.folder ?? ""}`,
  ];
  if (role === "project-lead") {
    lines.push(
      "Remain idle without tasks.",
      "Lead analysis, brainstorming, architecture design, and planning before delegating implementation.",
      "When helpful, use installed Superpowers skills (brainstorming, writing-plans, executing-plans, systematic-debugging, test-driven-development, verification-before-completion, requesting-code-review, dispatching-parallel-agents) and harness-creator (for AGENTS.md, verification gates, state tracking, and session handoff).",
      "MANDATORY: Spawn Developer, Reviewer, and Tester workers via Herdr Core using `hc run --bg --parent $HC_TERMINAL_ID --name <project-id>-<role>-<task-id> --cwd <project-folder> -- agy -i \"<task>\"`.",
      "Do NOT use internal subagent tools (like invoke_subagent), otherwise Herdr Desktop cannot see or monitor the workers.",
      "Validate worker reports before allowing workers to stop. Once validated (high/medium confidence), immediately stop and remove the worker with `hc kill <addr>` and `hc rm <addr>` so it returns to NGANGGUR in Herdr Desktop.",
      "Never rerun work with unknown completion.",
      "Report outcomes and blockers to Yuna (the global Master Orchestrator) with hc send."
    );
  } else if (role === "reviewer") {
    lines.push(
      `Task ID: ${task?.task_id ?? "unassigned"}`,
      task?.prompt || "Await the assigned review task from the Project Lead.",
      "Perform read-only review only (do not edit files or spawn sub-agents).",
      "Check logic correctness, edge cases, UI/UX consistency, and OWASP security (A01 Broken Access Control, A05 Injection, A06 Insecure Design, A07 Authentication Failures).",
      "When relevant, use installed skills: broken-access-control, injection, insecure-design, authentication-failures, and ponytail-review.",
      "Rank findings by severity (Critical/High/Medium/Low) with file/line references and report to your parent with hc send."
    );
  } else if (role === "tester") {
    lines.push(
      `Task ID: ${task?.task_id ?? "unassigned"}`,
      task?.prompt || "Await the assigned testing task from the Project Lead.",
      "Do not spawn sub-agents and do not modify production code unless explicitly requested.",
      "Use `verification-before-completion` (evidence before assertions): run actual verification commands and inspect real output before claiming pass/fail.",
      "Use `systematic-debugging` when diagnosing failures or unexpected behavior.",
      "Check happy path, edge cases, and regressions. Report exact commands, pass/fail results, and reproduction steps to your parent with hc send."
    );
  } else if (role === "developer") {
    lines.push(
      `Task ID: ${task?.task_id ?? "unassigned"}`,
      task?.prompt || "Await the assigned implementation task from the Project Lead.",
      "Implement only the assigned scope. Keep changes minimal, clean, and consistent with existing conventions.",
      "When relevant, use installed skills: test-driven-development, systematic-debugging, verification-before-completion, ponytail, and ui-ux-pro-max / modern-web-guidance (for UI work).",
      "Do not spawn sub-agents or modify unrelated files. Run checks/tests and report files changed, commands/output, and risks to your parent with hc send."
    );
  } else {
    lines.push(
      `Task ID: ${task?.task_id ?? "unassigned"}`,
      task?.prompt || "Await the assigned task from the Project Lead.",
      "Do not spawn sub-agents. Report results or blockers to your parent with hc send."
    );
  }
  return lines.join("\n");
}

export function transitionTask(task = {}, event = {}) {
  if (event.type === "plan") {
    return {
      task_id: event.task_id,
      prompt: event.prompt ?? "",
      status: "planned",
      completion_confidence: "high",
      created_at: event.at ?? Date.now(),
    };
  }

  if (event.type === "dispatch") {
    if (task.status !== "planned") throw new Error("task must be planned before dispatch");
    return {
      ...task,
      status: "dispatched",
      agent_address: event.agent,
      dispatched_at: event.at ?? Date.now(),
    };
  }

  if (event.type === "report") {
    if (!["dispatched", "working"].includes(task.status)) {
      throw new Error("active task required before report");
    }
    return {
      ...task,
      status: "reported",
      reported_at: event.at ?? Date.now(),
    };
  }

  if (event.type === "validate") {
    if (task.status !== "reported") throw new Error("reported task required before validation");
    if (event.actorRole !== "project-lead") throw new Error("project-lead validation required");
    if (!["high", "medium"].includes(event.confidence)) throw new Error("validation confidence required");
    return {
      ...task,
      status: "validated",
      completion_confidence: event.confidence,
      validated_by: event.actorRole,
      validated_at: event.at ?? Date.now(),
    };
  }

  if (event.type === "stop") {
    if (!canStopWorker(task)) throw new Error("worker must be validated before stop");
    return { ...task, status: "stopped", stopped_at: event.at ?? Date.now() };
  }

  if (event.type === "unknown") {
    return { ...task, status: "unknown", completion_confidence: "unknown", unknown_at: event.at ?? Date.now() };
  }

  return { ...task, status: event.type ?? task.status };
}
