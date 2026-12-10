#!/usr/bin/env node
// FlashFoods project orchestrator CLI.
//
// Agent-independent coordination over the existing `.AI/` knowledge base:
// plans, task packages, persistent state, and verification through the
// project's own npm scripts. No network calls, no model invocation —
// handoff documents let any coding agent execute a plan.
//
// Usage: node scripts/orchestrator.mjs <command> [args] [--json] [--yes]
// Commands: init status scan plan run verify history report resume

import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, "..");
// FF_ROOT lets tests run the orchestrator against a scratch directory.
export const ROOT = process.env.FF_ROOT || DEFAULT_ROOT;

const AI = ".AI";
const STATE_DIR = join(AI, "state");
const PLANS_DIR = join(AI, "plans", "active");
const TASKS_DIRS = ["pending", "in-progress", "completed"].map((s) =>
  join(AI, "tasks", s),
);
const REPORT_DIRS = ["scans", "implementation", "testing", "audits"].map((s) =>
  join(AI, "reports", s),
);

export const COMMANDS = [
  "init",
  "status",
  "scan",
  "plan",
  "run",
  "verify",
  "history",
  "report",
  "resume",
];

// Only ever executed by `verify`. Anything else is rejected — task text is
// never turned into a shell command.
export const VERIFY_ALLOWLIST = [
  ["git", "diff", "--check"],
  ["git", "status", "--short"],
  ["node", "--check", "scripts/orchestrator.mjs"],
  ["npm", "run", "test:unit"],
  ["npm", "test"],
];

const AREA_MAP = [
  { keys: ["analytic", "report", "dashboard", "vendor profile"], areas: ["routes/vendor-profile.js", "utils/vendor-analytics.js", "views/vendor/profile.ejs", "models/Order.js"] },
  { keys: ["payment", "refund", "razorpay", "phonepe", "easebuzz"], areas: ["routes/webhooks.js", "routes/orders.js", "utils/payment-confirmation.js", "utils/payment-reconciliation.js"] },
  { keys: ["order", "pickup", "otp", "qr", "cart", "checkout"], areas: ["routes/orders.js", "routes/cart.js", "utils/inventory.js", "utils/pickup-slots.js"] },
  { keys: ["menu", "inventory", "stock"], areas: ["routes/menu.js", "routes/vendor-inventory.js", "utils/inventory.js", "models/MenuItem.js"] },
  { keys: ["invoice", "bill"], areas: ["routes/billing.js", "utils/invoice/", "models/Invoice.js"] },
  { keys: ["auth", "login", "signup", "oauth", "session"], areas: ["routes/auth.js", "middleware/auth.js", "utils/google-auth.js"] },
  { keys: ["shop", "hour", "availability"], areas: ["utils/shop-hours.js", "utils/shop-availability.js", "models/Shop.js"] },
  { keys: ["notif", "fcm", "push"], areas: ["utils/notification-dispatch.js", "routes/api/fcm.js"] },
  { keys: ["admin"], areas: ["routes/admin.js", "utils/admin.js"] },
  { keys: ["socket", "realtime"], areas: ["socket/index.js"] },
];

// ---------------------------------------------------------------- state ---

function p(...parts) {
  return join(ROOT, ...parts);
}

export function loadJson(rel, fallback) {
  try {
    return JSON.parse(readFileSync(p(rel), "utf8"));
  } catch {
    return fallback;
  }
}

export function saveJson(rel, value) {
  mkdirSync(dirname(p(rel)), { recursive: true });
  writeFileSync(p(rel), JSON.stringify(value, null, 2) + "\n");
}

export function getState() {
  return loadJson(join(STATE_DIR, "orchestrator-state.json"), {
    initializedAt: null,
    lastScanAt: null,
    lastVerifyAt: null,
    lastVerifyResult: null,
    activePlan: null,
    plans: {},
    blockers: [],
  });
}

export function setState(state) {
  saveJson(join(STATE_DIR, "orchestrator-state.json"), state);
}

export function getHistory() {
  return loadJson(join(STATE_DIR, "execution-history.json"), []);
}

export function addHistory(entry) {
  const history = getHistory();
  history.push({ at: new Date().toISOString(), ...entry });
  saveJson(join(STATE_DIR, "execution-history.json"), history);
  return entry;
}

// ------------------------------------------------------------ task ids ---

export function nextTaskId(state) {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const n = Object.keys(state.plans || {}).length + 1;
  return `T-${day}-${String(n).padStart(2, "0")}`;
}

export function slugify(text, max = 48) {
  return (
    String(text || "untitled")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max) || "untitled"
  );
}

// --------------------------------------------------------------- scan ----

const SCAN_AREAS = [
  "routes",
  "models",
  "middleware",
  "utils",
  "views",
  "config",
  "socket",
  "tests/unit",
  "public/js",
];

export function scanRepo() {
  const result = { at: new Date().toISOString(), areas: {}, totals: { files: 0 } };
  for (const area of SCAN_AREAS) {
    const dir = p(area);
    const files = [];
    const walk = (d) => {
      let entries = [];
      try {
        entries = readdirSync(d);
      } catch {
        return;
      }
      for (const e of entries) {
        if (e === "node_modules" || e.startsWith(".")) continue;
        const full = join(d, e);
        try {
          if (statSync(full).isDirectory()) walk(full);
          else files.push(full.slice(ROOT.length + 1));
        } catch {
          /* unreadable path: skip */
        }
      }
    };
    walk(dir);
    result.areas[area] = { files: files.length, sample: files.slice(0, 12) };
    result.totals.files += files.length;
  }
  // Never read .env or print secrets: record only variable NAMES from .env.example.
  try {
    const example = readFileSync(p(".env.example"), "utf8");
    result.envVars = [...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);
  } catch {
    result.envVars = [];
  }
  return result;
}

// --------------------------------------------------------------- plan ----

export function analyzeRequirement(text) {
  const lower = String(text || "").toLowerCase();
  const hits = [];
  for (const { keys, areas } of AREA_MAP) {
    if (keys.some((k) => lower.includes(k))) hits.push(...areas);
  }
  return [...new Set(hits)];
}

export function buildPlan({ title, requirement, areas, risks = [], tasks = [] }) {
  const created = new Date().toISOString();
  const id = `${slugify(title)}-${created.slice(0, 10)}`;
  return { id, title, requirement, areas, risks, tasks, created, status: "planned" };
}

export function planTemplate(plan) {
  const lines = [
    `# Implementation plan: ${plan.title}`,
    ``,
    `- Plan id: \`${plan.id}\``,
    `- Created: ${plan.created}`,
    `- Status: ${plan.status}`,
    ``,
    `## Requirement`,
    ``,
    `${plan.requirement}`,
    ``,
    `## Affected components`,
    ``,
  ];
  for (const a of plan.areas) lines.push(`- \`${a}\``);
  if (!plan.areas.length) lines.push(`- _none identified — inspect before coding_`);
  lines.push(``, `## Risks`, ``);
  for (const r of plan.risks) lines.push(`- ${r}`);
  if (!plan.risks.length) lines.push(`- _none recorded_`);
  lines.push(``, `## Tasks`, ``);
  plan.tasks.forEach((t, i) => lines.push(`${i + 1}. [ ] ${t} (acceptance: verified by focused test or review)`));
  if (!plan.tasks.length) lines.push(`_No tasks yet — break the requirement down before running._`);
  lines.push(``, `> Planning only. No application code was modified to produce this plan.`, ``);
  return lines.join("\n");
}

// ------------------------------------------------------------ commands ---

function out(data, json) {
  if (json) console.log(JSON.stringify(data, null, 2));
  else if (typeof data === "string") console.log(data);
  else console.log(JSON.stringify(data, null, 2));
  return data;
}

function fail(message) {
  console.error(`error: ${message}`);
  return { ok: false, error: message };
}

export function cmdInit() {
  const created = [];
  for (const d of [STATE_DIR, PLANS_DIR, ...TASKS_DIRS, ...REPORT_DIRS, join(AI, "templates")]) {
    if (!existsSync(p(d))) {
      mkdirSync(p(d), { recursive: true });
      created.push(d);
    }
  }
  const state = getState();
  if (!state.initializedAt) {
    state.initializedAt = new Date().toISOString();
    setState(state);
  }
  if (!existsSync(p(join(STATE_DIR, "execution-history.json")))) {
    saveJson(join(STATE_DIR, "execution-history.json"), []);
  }
  // Validate: package.json exists and exposes the test scripts verification needs.
  let scripts = [];
  try {
    scripts = Object.keys(JSON.parse(readFileSync(p("package.json"), "utf8")).scripts || {});
  } catch {
    return fail("package.json missing or unreadable — run from the repository root.");
  }
  const missing = ["test", "test:unit"].filter((s) => !scripts.includes(s));
  addHistory({ command: "init", created, missingScripts: missing });
  return {
    ok: missing.length === 0,
    initializedAt: state.initializedAt,
    created,
    scripts,
    warning: missing.length ? `package.json lacks: ${missing.join(", ")}` : undefined,
  };
}

export function cmdStatus() {
  const state = getState();
  return {
    ok: true,
    initialized: !!state.initializedAt,
    activePlan: state.activePlan,
    plans: state.plans,
    taskFiles: {
      pending: safeList(TASKS_DIRS[0]),
      inProgress: safeList(TASKS_DIRS[1]),
      completed: safeList(TASKS_DIRS[2]),
    },
    lastScanAt: state.lastScanAt,
    lastVerifyAt: state.lastVerifyAt,
    lastVerifyResult: state.lastVerifyResult,
    blockers: state.blockers,
  };
}

function safeList(dir) {
  try {
    return readdirSync(p(dir)).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
}

export function cmdScan({ json } = {}) {
  const result = scanRepo();
  const stamp = new Date().toISOString().slice(0, 10);
  const rel = join(AI, "reports", "scans", `scan-${stamp}.json`);
  saveJson(rel, result);
  const state = getState();
  state.lastScanAt = result.at;
  setState(state);
  addHistory({ command: "scan", files: result.totals.files, report: rel });
  return { ok: true, ...result, report: rel };
}

export function cmdPlan(requirement, { title } = {}) {
  if (!requirement || !String(requirement).trim()) {
    return fail("plan requires a requirement string: plan \"<what to build>\"");
  }
  const areas = analyzeRequirement(requirement);
  const plan = buildPlan({
    title: title || String(requirement).split(".")[0].slice(0, 60),
    requirement: String(requirement).trim(),
    areas,
    risks: ["Cross-vendor data leak if shop scoping is client-derived — always derive from session."],
  });
  const state = getState();
  const id = nextTaskId(state);
  plan.taskId = id;
  writeFileSync(p(PLANS_DIR, `${plan.id}.md`), planTemplate(plan));
  writeFileSync(
    p(TASKS_DIRS[0], `${id}-${slugify(plan.title)}.md`),
    `# ${id}: ${plan.title}\n\nStatus: pending\nPlan: \`${PLANS_DIR}/${plan.id}.md\`\n\n## Requirement\n\n${plan.requirement}\n`,
  );
  state.plans[plan.id] = { taskId: id, title: plan.title, status: "planned", created: plan.created };
  setState(state);
  addHistory({ command: "plan", plan: plan.id, taskId: id, areas });
  return { ok: true, plan: plan.id, taskId: id, areas, file: join(PLANS_DIR, `${plan.id}.md`) };
}

export function cmdRun(planId, { resume = false } = {}) {
  if (!planId) return fail("run requires a plan id: run <plan-id>");
  const state = getState();
  const plan = state.plans[planId];
  if (!plan) return fail(`unknown plan "${planId}" — see ${PLANS_DIR}/`);
  if ((plan.status === "in-progress" || plan.status === "completed") && !resume) {
    return fail(`plan "${planId}" is already ${plan.status} — pass --resume to continue it.`);
  }
  const handoff = [
    `# Handoff: ${plan.title}`,
    ``,
    `- Plan: \`${PLANS_DIR}/${planId}.md\``,
    `- Task: ${plan.taskId} (pending → in-progress)`,
    `- Started: ${new Date().toISOString()}`,
    ``,
    `## For the executing agent`,
    ``,
    `1. Read root \`AGENTS.md\`, then \`.AI/README.md\` and the mapped docs.`,
    `2. Implement the plan's tasks in order; keep diffs minimal.`,
    `3. Run focused tests, then \`node scripts/orchestrator.mjs verify --check-only\`.`,
    `4. Record evidence in this file; do not claim unverified completion.`,
    ``,
    `## Checkpoints`,
    ``,
    `- [ ] task implementation`,
    `- [ ] focused tests pass`,
    `- [ ] verification recorded`,
    ``,
  ].join("\n");
  writeFileSync(p(PLANS_DIR, `${planId}.handoff.md`), handoff);
  try {
    const pendingFile = safeList(TASKS_DIRS[0]).find((f) => f.startsWith(plan.taskId));
    if (pendingFile) {
      const body = readFileSync(p(TASKS_DIRS[0], pendingFile), "utf8").replace("Status: pending", "Status: in-progress");
      writeFileSync(p(TASKS_DIRS[1], pendingFile), body);
      unlinkSync(p(TASKS_DIRS[0], pendingFile));
    }
  } catch { /* task file move is best-effort; state is authoritative */ }
  plan.status = "in-progress";
  state.activePlan = planId;
  state.plans[planId] = plan;
  setState(state);
  addHistory({ command: "run", plan: planId, handoff: join(PLANS_DIR, `${planId}.handoff.md`) });
  return { ok: true, plan: planId, status: plan.status, handoff: join(PLANS_DIR, `${planId}.handoff.md`) };
}

export function isAllowedVerify(argv) {
  return VERIFY_ALLOWLIST.some(
    (allowed) =>
      allowed.length === argv.length && allowed.every((part, i) => argv[i] === part),
  );
}

export function cmdVerify({ full = false, cwd = ROOT } = {}) {
  // Fast gate by default; --full runs the real unit suite (slow, honest).
  const commands = full
    ? [["git", "diff", "--check"], ["node", "--check", "scripts/orchestrator.mjs"], ["npm", "run", "test:unit"]]
    : [["git", "diff", "--check"], ["node", "--check", "scripts/orchestrator.mjs"]];
  const results = [];
  for (const argv of commands) {
    if (!isAllowedVerify(argv)) {
      results.push({ argv, ok: false, error: "not in verify allowlist — refused" });
      continue;
    }
    try {
      const output = execSync(argv.join(" "), { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      results.push({ argv, ok: true, output: output.slice(-2000) });
    } catch (err) {
      results.push({ argv, ok: false, output: String(err.stdout || err.message).slice(-2000) });
    }
  }
  const ok = results.every((r) => r.ok);
  const state = getState();
  state.lastVerifyAt = new Date().toISOString();
  state.lastVerifyResult = ok ? "pass" : "fail";
  setState(state);
  const stamp = new Date().toISOString().slice(0, 10);
  writeFileSync(
    p(AI, "reports", "testing", `verify-${stamp}.md`),
    `# Verification ${stamp}\n\nResult: ${ok ? "PASS" : "FAIL"}\n\n${results.map((r) => `## \`${r.argv.join(" ")}\`\n\n${r.ok ? "pass" : "FAIL"}\n\n    ${String(r.output || r.error || "").trim().split("\n").slice(-20).join("\n    ")}\n`).join("\n")}`,
  );
  addHistory({ command: "verify", full, ok, results: results.map((r) => ({ argv: r.argv, ok: r.ok })) });
  return { ok, results };
}

export function cmdHistory({ limit = 20 } = {}) {
  return { ok: true, entries: getHistory().slice(-limit) };
}

export function cmdReport(planId) {
  const state = getState();
  const target = planId || state.activePlan;
  if (!target || !state.plans[target]) {
    return fail("report requires a plan id (or an active plan): report <plan-id>");
  }
  let diffStat = "";
  try {
    diffStat = execSync("git diff --stat", { cwd: ROOT, encoding: "utf8" }).slice(0, 4000);
  } catch {
    diffStat = "(git diff unavailable)";
  }
  const plan = state.plans[target];
  const body = [
    `# Implementation report: ${plan.title}`,
    ``,
    `- Plan: \`${PLANS_DIR}/${target}.md\``,
    `- Task: ${plan.taskId}`,
    `- Status: ${plan.status}`,
    `- Generated: ${new Date().toISOString()}`,
    `- Last verification: ${state.lastVerifyAt || "none"} (${state.lastVerifyResult || "unknown"})`,
    ``,
    `## Files changed (working tree)`,
    ``,
    "```",
    diffStat.trim() || "(no changes)",
    "```",
    ``,
    `## Outstanding issues`,
    ``,
    ...state.blockers.map((b) => `- BLOCKED: ${b}`),
    ...(state.blockers.length ? [] : ["- none recorded"]),
    ``,
  ].join("\n");
  const stamp = new Date().toISOString().slice(0, 10);
  const rel = join(AI, "reports", "implementation", `${target}-${stamp}.md`);
  mkdirSync(p(dirname(rel)), { recursive: true });
  writeFileSync(p(rel), body);
  addHistory({ command: "report", plan: target, report: rel });
  return { ok: true, report: rel };
}

export function cmdResume() {
  const state = getState();
  const history = getHistory();
  const lastRun = [...history].reverse().find((h) => h.command === "run" || h.command === "plan");
  const activePlan = state.activePlan && state.plans[state.activePlan] ? state.activePlan : lastRun?.plan;
  if (!activePlan || !state.plans[activePlan]) {
    return fail("nothing to resume — no plan or run recorded in state.");
  }
  const plan = state.plans[activePlan];
  state.activePlan = activePlan;
  if (plan.status !== "completed") plan.status = "in-progress";
  setState(state);
  addHistory({ command: "resume", plan: activePlan });
  let planDoc = "";
  try {
    planDoc = readFileSync(p(PLANS_DIR, `${activePlan}.md`), "utf8").slice(0, 3000);
  } catch {
    planDoc = "(plan document missing)";
  }
  return { ok: true, plan: activePlan, status: plan.status, taskId: plan.taskId, planPreview: planDoc };
}

// ------------------------------------------------------------------ cli ---

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = { json: false, yes: false, full: false, resume: false, checkOnly: false, title: null };
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") flags.json = true;
    else if (a === "--yes") flags.yes = true;
    else if (a === "--full") flags.full = true;
    else if (a === "--resume") flags.resume = true;
    else if (a === "--check-only") flags.checkOnly = true;
    else if (a === "--title" && rest[i + 1]) flags.title = rest[++i];
    else if (!a.startsWith("--")) positional.push(a);
    else return { error: `unknown flag "${a}"` };
  }
  return { command, positional, flags };
}

const HELP = `FlashFoods orchestrator — agent-independent task coordination.

Usage: node scripts/orchestrator.mjs <command> [args] [flags]

  init                 create state/plans/tasks/reports dirs, validate config
  status               project state, tasks, last verification, blockers
  scan                 inspect repo structure -> .AI/reports/scans/ (never prints secrets)
  plan "<requirement>" analyze, identify components, save .AI/plans/active/ (no app code touched)
  run <plan-id>        open handoff doc, move task pending -> in-progress (use --resume to continue)
  verify [--full]      allowlisted checks only; --full runs the real unit suite
  history              execution history
  report [plan-id]     structured implementation report from state + git diff
  resume               restore the last incomplete plan from saved state

Flags: --json (machine output) --title "<plan title>" (plan)
`;

async function main(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error) return fail(parsed.error);
  const { command, positional, flags } = parsed;
  if (!command || command === "help" || command === "--help") {
    console.log(HELP);
    return { ok: true };
  }
  if (!COMMANDS.includes(command)) {
    const r = fail(`unknown command "${command}". Valid: ${COMMANDS.join(", ")}`);
    process.exitCode = 1;
    return r;
  }
  const json = flags.json;
  let result;
  switch (command) {
    case "init": result = out(cmdInit(), json); break;
    case "status": result = out(cmdStatus(), json); break;
    case "scan": result = out(cmdScan({ json }), json); break;
    case "plan": result = out(cmdPlan(positional.join(" "), { title: flags.title }), json); break;
    case "run": result = out(cmdRun(positional[0], { resume: flags.resume }), json); break;
    case "verify": result = out(cmdVerify({ full: flags.full }), json); break;
    case "history": result = out(cmdHistory(), json); break;
    case "report": result = out(cmdReport(positional[0]), json); break;
    case "resume": result = out(cmdResume(), json); break;
    default: result = fail(`unknown command "${command}"`);
  }
  if (result && result.ok === false) process.exitCode = 1;
  return result;
}

const invokedAsScript =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) {
  await main(process.argv.slice(2));
}
