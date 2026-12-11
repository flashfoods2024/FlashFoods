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
  renameSync,
  rmSync,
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
  let raw;
  try {
    raw = readFileSync(p(rel), "utf8");
  } catch {
    return fallback;
  }
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    // P0: never silently discard corrupt state — quarantine it for inspection.
    quarantineCorruptFile(rel);
    return fallback;
  }
}

export function quarantineCorruptFile(rel) {
  try {
    const full = p(rel);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = `${full}.corrupt-${stamp}.bak`;
    writeFileSync(backup, readFileSync(full, "utf8"));
    unlinkSync(full);
    return backup.slice(ROOT.length + 1);
  } catch {
    return null;
  }
}

export function saveJson(rel, value) {
  const full = p(rel);
  mkdirSync(dirname(full), { recursive: true });
  // P0: atomic write — tmp file + rename, so a crash never leaves half a JSON.
  const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, full);
  sweepStaleTmpFiles(dirname(full));
}

export function sweepStaleTmpFiles(dir) {
  // R6: best-effort cleanup of orphaned write-tmp files older than one hour.
  // Only `*.tmp-<pid>-<epoch>` files are candidates — the `.lock` directory
  // never matches — and a tmp is removed only when its owner pid is dead
  // (or is this process), so live writers are never disturbed.
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of entries) {
    const m = /^(.*)\.tmp-(\d+)-(\d+)$/.exec(name);
    if (!m) continue;
    const pid = parseInt(m[2], 10);
    let age = Infinity;
    try {
      age = now - statSync(join(dir, name)).mtimeMs;
    } catch {
      continue;
    }
    if (age <= TMP_MAX_AGE_MS) continue;
    if (pid !== process.pid && isPidAlive(pid)) continue;
    try {
      unlinkSync(join(dir, name));
    } catch {
      /* best-effort */
    }
  }
}

// ------------------------------------------------------- state lock ---
// Cross-process mutual exclusion for state/history mutations. Atomicity comes
// from mkdir(2): exactly one process wins (EEXIST for the rest). The rev check
// in setStateCritical stays as defense-in-depth for writers that bypass the
// lock (e.g. external editors).
//
// Call-graph note: every mutation path is synchronous (execSync + *Sync IO),
// so a process-local depth counter makes the lock safely reentrant —
// cmdPlan/cmdRun hold the lock across their whole transaction while the
// public setState/addHistory they call re-enter without deadlock.

export const LOCK_DIR = join(STATE_DIR, ".lock");
export const LOCK_TIMEOUT_MS = 15000;
export const LOCK_STALE_MS = 30000;
export const LOCK_CRASH_GRACE_MS = 2000;
export const TMP_MAX_AGE_MS = 3600000; // 1h, R6 hygiene

let lockDepth = 0;

function readLockMeta() {
  try {
    const raw = readFileSync(p(join(LOCK_DIR, "owner.json")), "utf8");
    const meta = JSON.parse(raw);
    if (meta && typeof meta.pid === "number" && typeof meta.at === "number") return meta;
    return { pid: null, at: 0, corrupt: true };
  } catch {
    return null; // lock dir without readable metadata
  }
}

function lockDirAgeMs() {
  try {
    return Date.now() - statSync(p(LOCK_DIR)).mtimeMs;
  } catch {
    return Infinity;
  }
}

function isPidAlive(pid) {
  if (typeof pid !== "number" || !Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH = no such process (dead). EPERM = exists but no permission.
    // Any other/ambiguous error → conservatively treat as alive.
    return !err || err.code !== "ESRCH";
  }
}

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* polling is best-effort; the loop re-checks the deadline */
  }
}

export function acquireStateLock({ timeoutMs = LOCK_TIMEOUT_MS } = {}) {
  if (lockDepth > 0) {
    lockDepth++;
    return { ok: true, reentrant: true };
  }
  const deadline = Date.now() + timeoutMs;
  let lastReason = "unknown";
  for (;;) {
    let created = false;
    try {
      mkdirSync(p(LOCK_DIR));
      created = true;
    } catch (err) {
      if (!err || (err.code !== "EEXIST" && err.code !== "EISDIR")) {
        return { ok: false, error: `cannot create state lock (permission/FS error: ${err && err.code}) — refusing to mutate state without mutual exclusion` };
      }
      created = false;
    }
    if (created) {
      // Claim ownership; "wx" fails if metadata somehow already exists, in
      // which case we do NOT own the lock and fall through to inspection.
      try {
        writeFileSync(
          p(join(LOCK_DIR, "owner.json")),
          JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n",
          { flag: "wx" },
        );
        lockDepth = 1;
        return { ok: true };
      } catch {
        lastReason = "won mkdir but lost metadata claim — re-inspecting";
      }
    } else {
      // Lock dir exists and is not ours — decide wait vs reclaim.
      const meta = readLockMeta();
      const dirAge = lockDirAgeMs();
      const alive = meta ? isPidAlive(meta.pid) : false;
      const reclaimable =
        (!meta && dirAge > LOCK_STALE_MS) || // orphaned dir, no metadata, very old
        (meta && meta.corrupt && dirAge > LOCK_STALE_MS) || // unreadable metadata, very old
        (meta && !meta.corrupt && !alive && dirAge > LOCK_CRASH_GRACE_MS); // owner demonstrably dead
      if (reclaimable) {
        try {
          rmSync(p(LOCK_DIR), { recursive: true, force: true });
        } catch {
          /* removal raced; re-loop and re-evaluate */
        }
        continue;
      }
      lastReason = !meta || (meta && meta.corrupt)
        ? `lock dir present without valid metadata (${Math.round(dirAge)}ms old; reclaim after ${LOCK_STALE_MS}ms)`
        : alive
          ? `held by live process ${meta.pid} (${Math.round(Date.now() - meta.at)}ms old) — never reclaiming a live owner`
          : `owner ${meta.pid} dead but crash-grace (${LOCK_CRASH_GRACE_MS}ms) not elapsed`;
    }
    if (Date.now() >= deadline) {
      return { ok: false, timeout: true, error: `state lock busy after ${timeoutMs}ms (${lastReason}); another agent holds .AI/state/.lock — retry or investigate a stuck holder` };
    }
    sleepSyncMs(50);
  }
}

export function releaseStateLock() {
  if (lockDepth > 1) {
    lockDepth--;
    return;
  }
  if (lockDepth === 1) {
    lockDepth = 0;
    try {
      const meta = readLockMeta();
      if (meta && meta.pid === process.pid) rmSync(p(LOCK_DIR), { recursive: true, force: true });
    } catch {
      /* best-effort; a stale dir is reclaimed by the next acquirer */
    }
  }
}

export function withStateLock(fn, opts = {}) {
  const acq = acquireStateLock(opts);
  if (!acq.ok) return { ok: false, lockTimeout: true, error: acq.error };
  try {
    return fn();
  } finally {
    releaseStateLock();
  }
}

export function getState() {
  const state = loadJson(join(STATE_DIR, "orchestrator-state.json"), {
    initializedAt: null,
    lastScanAt: null,
    lastVerifyAt: null,
    lastVerifyResult: null,
    lastVerifyMode: null,
    activePlan: null,
    plans: {},
    counters: {},
    rev: 0,
    blockers: [],
  });
  if (typeof state.rev !== "number") state.rev = 0;
  if (!state.counters || typeof state.counters !== "object") state.counters = {};
  if (!state.plans || typeof state.plans !== "object") state.plans = {};
  if (!Array.isArray(state.blockers)) state.blockers = [];
  // Optimistic-concurrency base: stripped on write, never persisted.
  state._baseRev = state.rev;
  return state;
}

export function setState(state) {
  // R1: the read-modify-write below runs under the cross-process lock;
  // the rev check remains as defense-in-depth for lock bypassers.
  const r = withStateLock(() => setStateCritical(state));
  if (r && r.lockTimeout) return { ok: false, lockTimeout: true, error: r.error };
  return r;
}

function setStateCritical(state) {
  // P0: refuse to silently overwrite a concurrent writer's update.
  // Returns { ok, rev } or { ok: false, conflict: true }.
  const baseRev = state._baseRev;
  let current = null;
  try {
    current = JSON.parse(readFileSync(p(join(STATE_DIR, "orchestrator-state.json")), "utf8"));
  } catch {
    current = null;
  }
  if (baseRev !== undefined && current && typeof current.rev === "number" && current.rev !== baseRev) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      saveJson(
        join(STATE_DIR, `orchestrator-state.conflict-${stamp}.json`),
        { attemptedBaseRev: baseRev, current, attempted: { ...state, _baseRev: undefined } },
      );
    } catch {
      /* conflict evidence is best-effort; the refusal is the guarantee */
    }
    return { ok: false, conflict: true, currentRev: current.rev };
  }
  const next = { ...state };
  delete next._baseRev;
  next.rev = (current && typeof current.rev === "number" ? current.rev : baseRev || 0) + 1;
  saveJson(join(STATE_DIR, "orchestrator-state.json"), next);
  state._baseRev = next.rev;
  state.rev = next.rev;
  return { ok: true, rev: next.rev };
}

export function getHistory() {
  return loadJson(join(STATE_DIR, "execution-history.json"), []);
}

export function addHistory(entry) {
  // R1: serialized under the cross-process lock — no lost appends.
  // Never silently discards: a lock-acquisition failure preserves the entry
  // in a conflict file and reports { ok: false }.
  const r = withStateLock(() => addHistoryCritical(entry));
  if (r && r.lockTimeout) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      saveJson(join(STATE_DIR, `execution-history.conflict-${stamp}.json`), [
        { at: new Date().toISOString(), ...entry, lockTimeout: true },
      ]);
    } catch {
      /* evidence is best-effort */
    }
    return { ok: false, lockTimeout: true, error: r.error, entry };
  }
  return r;
}

function addHistoryCritical(entry) {
  // P0: retry on concurrent modification so parallel agents don't lose entries.
  const rel = join(STATE_DIR, "execution-history.json");
  for (let attempt = 0; attempt < 5; attempt++) {
    let raw = null;
    let mtime = null;
    try {
      raw = readFileSync(p(rel), "utf8");
      mtime = statSync(p(rel)).mtimeMs;
    } catch {
      raw = null;
      mtime = null;
    }
    let history = [];
    if (raw && raw.trim()) {
      try {
        history = JSON.parse(raw);
      } catch {
        quarantineCorruptFile(rel);
        history = [];
      }
      if (!Array.isArray(history)) history = [];
    }
    history.push({ at: new Date().toISOString(), ...entry });
    try {
      if (mtime !== null) {
        const now = statSync(p(rel)).mtimeMs;
        if (now !== mtime) continue; // someone else wrote — re-read and retry
      }
    } catch {
      /* file vanished mid-write; proceed to create it */
    }
    saveJson(rel, history);
    return entry;
  }
  // Retries exhausted: preserve the attempt as a conflict file instead of dropping it.
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    saveJson(join(STATE_DIR, `execution-history.conflict-${stamp}.json`), [
      { at: new Date().toISOString(), ...entry },
    ]);
  } catch {
    /* evidence is best-effort */
  }
  return entry;
}

// ------------------------------------------------------------ task ids ---

export function nextTaskId(state) {
  // P0: persistent per-day counter — never reuses a number after plan deletion
  // and never collides across date rollovers.
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const existing = Object.values(state.plans || {})
    .map((pl) => pl && pl.taskId)
    .filter((id) => typeof id === "string" && id.startsWith(`T-${day}-`))
    .map((id) => parseInt(id.slice(-2), 10))
    .filter((n) => Number.isFinite(n));
  const maxExisting = existing.length ? Math.max(...existing) : 0;
  const counter = (state.counters && state.counters[day]) || 0;
  const n = Math.max(maxExisting, counter) + 1;
  return `T-${day}-${String(n).padStart(2, "0")}`;
}

export function consumeTaskId(state, taskId) {
  // Records the issued id so a later deleted-plan state can never reissue it.
  const m = /^T-(\d{8})-(\d{2,})$/.exec(taskId || "");
  if (!m) return;
  const day = m[1];
  const n = parseInt(m[2], 10);
  if (!state.counters || typeof state.counters !== "object") state.counters = {};
  if (!(state.counters[day] >= n)) state.counters[day] = n;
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
    const stored = setState(state);
    if (!stored.ok) {
      return fail(
        `state conflict during init (rev ${stored.currentRev}). Re-run init; no application code was touched.`,
      );
    }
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
    lastVerifyMode: state.lastVerifyMode || null,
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
  const stored = setState(state);
  if (!stored.ok) {
    addHistory({ command: "scan", files: result.totals.files, report: rel, stateConflict: true });
    return fail(
      `state conflict: orchestrator-state.json changed during scan (rev ${stored.currentRev}). The scan report above was still written.`,
    );
  }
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
  // R3: id allocation + file creation + state registration are one atomic
  // transaction under the cross-process lock: concurrent planners can neither
  // receive duplicate ids nor leave orphaned files behind.
  const tx = withStateLock(() => {
    const state = getState();
    // Existing file must never be overwritten: a state-known plan id means a
    // genuine duplicate request (refuse); a file without a state entry is an
    // orphan from an interrupted run (quarantine, record, proceed).
    const planRel = join(PLANS_DIR, `${plan.id}.md`);
    if (state.plans[plan.id]) {
      return fail(`plan "${plan.id}" already exists (task ${state.plans[plan.id].taskId}) — refusing to overwrite; use a different title or resume the existing plan.`);
    }
    let recoveredOrphan = null;
    if (existsSync(p(planRel))) {
      recoveredOrphan = uniqueReportPath(planRel.replace(/\.md$/, ".orphan.md"));
      try {
        renameSync(p(planRel), p(recoveredOrphan));
      } catch (err) {
        return fail(`orphaned plan file "${planRel}" exists and cannot be quarantined (${err && err.code}) — refusing to overwrite; inspect or move it manually.`);
      }
    }
    // Allocate a task id whose file path is free (crash leftovers included).
    let id = null;
    let taskRel = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidate = nextTaskId(state);
      consumeTaskId(state, candidate);
      const rel = join(TASKS_DIRS[0], `${candidate}-${slugify(plan.title)}.md`);
      if (!existsSync(p(rel))) {
        id = candidate;
        taskRel = rel;
        break;
      }
    }
    if (!id) {
      return fail("could not allocate a free task id after 100 attempts — inspect .AI/tasks/pending/ for stale files.");
    }
    plan.taskId = id;
    const written = [planRel, taskRel];
    try {
      writeFileSync(p(planRel), planTemplate(plan));
      writeFileSync(
        p(taskRel),
        `# ${id}: ${plan.title}\n\nStatus: pending\nPlan: \`${PLANS_DIR}/${plan.id}.md\`\n\n## Requirement\n\n${plan.requirement}\n`,
      );
    } catch (err) {
      quarantineWrittenFiles(written);
      return fail(`could not write plan/task files (${err && err.code}) — partial files quarantined, nothing registered.`);
    }
    state.plans[plan.id] = { taskId: id, title: plan.title, status: "planned", created: plan.created };
    const stored = setState(state);
    if (!stored.ok) {
      // Registration failed after files were written: quarantine them so no
      // orphan (and no duplicate id) survives the failure.
      quarantineWrittenFiles(written);
      const why = stored.lockTimeout ? stored.error : `state conflict (rev ${stored.currentRev})`;
      return fail(
        `plan files quarantined: state registration failed (${why}). Re-run plan; no application code was touched.`,
      );
    }
    addHistory({ command: "plan", plan: plan.id, taskId: id, areas, ...(recoveredOrphan ? { recoveredOrphan } : {}) });
    return { ok: true, plan: plan.id, taskId: id, areas, file: join(PLANS_DIR, `${plan.id}.md`), ...(recoveredOrphan ? { recoveredOrphan } : {}) };
  });
  if (tx && tx.lockTimeout) {
    return fail(`plan not created: ${tx.error}`);
  }
  return tx;
}

export function quarantineWrittenFiles(rels) {
  // Move just-written coordination files aside; never delete user content.
  for (const rel of rels) {
    try {
      if (!existsSync(p(rel))) continue;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      renameSync(p(rel), p(rel.replace(/\.md$/, `.orphan-${stamp}.md`)));
    } catch {
      /* best-effort; the failure is already being reported */
    }
  }
}

// -------------------------------------------------------- git audit ---
// P0: complete working-tree visibility — staged, unstaged, untracked, deleted.

export function getWorkingTreeStatus({ cwd = ROOT } = {}) {
  const empty = {
    available: false,
    staged: [],
    unstaged: [],
    untracked: [],
    deleted: [],
    dirty: false,
  };
  let porcelain;
  try {
    porcelain = execSync("git status --porcelain=v1", { cwd, encoding: "utf8" });
  } catch {
    return empty;
  }
  const status = {
    available: true,
    staged: [],
    unstaged: [],
    untracked: [],
    deleted: [],
    dirty: false,
  };
  for (const line of porcelain.split("\n")) {
    if (!line.trim()) continue;
    const x = line[0];
    const y = line[1];
    let file = line.slice(3);
    const arrow = file.indexOf(" -> ");
    if (arrow !== -1) file = file.slice(arrow + 4); // renames: report the new path
    if (x === "?" && y === "?") {
      status.untracked.push(file);
      continue;
    }
    if (x !== " " && x !== "?") status.staged.push(file);
    if (y !== " " && y !== "?") status.unstaged.push(file);
    if (x === "D" || y === "D") status.deleted.push(file);
  }
  status.dirty =
    status.staged.length > 0 || status.unstaged.length > 0 || status.untracked.length > 0;
  return status;
}

export function checkDirtyGuard(status, allowDirty) {
  // Pure gate: dirty tree requires an explicit, auditable override.
  if (!status.available || !status.dirty) return { ok: true };
  if (allowDirty !== undefined && allowDirty !== null && allowDirty !== false && allowDirty !== "") {
    return { ok: true, override: true };
  }
  const files = [...status.staged, ...status.unstaged, ...status.untracked].slice(0, 15);
  return {
    ok: false,
    error:
      `working tree is dirty (${status.staged.length} staged, ` +
      `${status.unstaged.length} unstaged, ${status.untracked.length} untracked` +
      `${status.deleted.length ? `, includes ${status.deleted.length} deleted` : ""}). ` +
      `Refusing to run against unrecorded user modifications` +
      (files.length ? `: ${files.join(", ")}${files.length < status.staged.length + status.unstaged.length + status.untracked.length ? ", …" : ""}` : ".") +
      ` Re-run with --allow-dirty "<reason>" to override (the reason is recorded in history).`,
  };
}

export function uniqueReportPath(rel) {
  // P0: same-day reports must not silently overwrite each other.
  if (!existsSync(p(rel))) return rel;
  const dot = rel.lastIndexOf(".");
  const base = dot === -1 ? rel : rel.slice(0, dot);
  const ext = dot === -1 ? "" : rel.slice(dot);
  const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
  const timed = `${base}-${stamp}${ext}`;
  if (!existsSync(p(timed))) return timed;
  let n = 2;
  while (existsSync(p(`${base}-${stamp}-${n}${ext}`))) n++;
  return `${base}-${stamp}-${n}${ext}`;
}

export function cmdRun(planId, { resume = false, allowDirty, cwd = ROOT } = {}) {
  if (!planId) return fail("run requires a plan id: run <plan-id>");
  const state = getState();
  const plan = state.plans[planId];
  if (!plan) return fail(`unknown plan "${planId}" — see ${PLANS_DIR}/`);
  if ((plan.status === "in-progress" || plan.status === "completed") && !resume) {
    return fail(`plan "${planId}" is already ${plan.status} — pass --resume to continue it.`);
  }
  // P0: never execute against a dirty tree without a recorded override.
  const tree = getWorkingTreeStatus({ cwd });
  const gate = checkDirtyGuard(tree, allowDirty);
  if (!gate.ok) return fail(gate.error);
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
  // R1/R3: task-file move + state registration are one locked transaction;
  // a pre-existing in-progress file is backed up, never overwritten.
  const tx = withStateLock(() => {
    try {
      const pendingFile = safeList(TASKS_DIRS[0]).find((f) => f.startsWith(plan.taskId));
      if (pendingFile) {
        const dest = p(TASKS_DIRS[1], pendingFile);
        if (existsSync(dest)) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          renameSync(dest, p(TASKS_DIRS[1], pendingFile.replace(/\.md$/, `.bak-${stamp}.md`)));
        }
        const body = readFileSync(p(TASKS_DIRS[0], pendingFile), "utf8").replace("Status: pending", "Status: in-progress");
        writeFileSync(dest, body);
        unlinkSync(p(TASKS_DIRS[0], pendingFile));
      }
    } catch {
      return fail("could not move the task file pending → in-progress — state unchanged; inspect .AI/tasks/ manually.");
    }
    plan.status = "in-progress";
    state.activePlan = planId;
    state.plans[planId] = plan;
    const stored = setState(state);
    if (!stored.ok) {
      const why = stored.lockTimeout ? stored.error : `state conflict (rev ${stored.currentRev})`;
      return fail(
        `run not started: state registration failed (${why}). No application code was touched.`,
      );
    }
    return { ok: true };
  });
  if (!tx.ok) return tx.lockTimeout ? fail(`run not started: ${tx.error}`) : tx;
  addHistory({
    command: "run",
    plan: planId,
    handoff: join(PLANS_DIR, `${planId}.handoff.md`),
    ...(gate.override
      ? {
          dirtyOverride: true,
          dirtyReason: typeof allowDirty === "string" ? allowDirty : "unspecified",
          dirtySummary: {
            staged: tree.staged.length,
            unstaged: tree.unstaged.length,
            untracked: tree.untracked.length,
            deleted: tree.deleted,
          },
        }
      : {}),
  });
  return { ok: true, plan: planId, status: plan.status, handoff: join(PLANS_DIR, `${planId}.handoff.md`) };
}

export function isAllowedVerify(argv, { root = ROOT } = {}) {
  if (
    VERIFY_ALLOWLIST.some(
      (allowed) =>
        allowed.length === argv.length && allowed.every((part, i) => argv[i] === part),
    )
  ) {
    return true;
  }
  // P0: changed-file syntax checks — same binary and flag as the allowlisted
  // entry, but the target must be a real in-repo .js/.mjs file with no shell
  // metacharacters, no absolute paths and no parent-directory escapes.
  // R4: existence is resolved against the same root the command will run in.
  if (argv.length === 3 && argv[0] === "node" && argv[1] === "--check") {
    const target = argv[2];
    if (typeof target !== "string" || target.startsWith("-") || target.includes("\0")) {
      return false;
    }
    if (/[;&|$`><*?(){}!#~]/.test(target)) return false;
    if (target.startsWith("/") || target.includes("..") || target.includes("\\")) return false;
    if (!/\.m?js$/.test(target)) return false;
    try {
      const full = resolve(root, target);
      if (full !== root && !full.startsWith(`${root}/`)) return false;
      return existsSync(full) && statSync(full).isFile();
    } catch {
      return false;
    }
  }
  return false;
}

export function changedJsFiles({ cwd = ROOT, cap = 20 } = {}) {
  // P0: validate what actually changed (staged + unstaged), not just the orchestrator.
  // R4: resolve against cwd (the tree the command will run in), not ROOT, so
  // the check works when tests drive verification from another directory.
  const tree = getWorkingTreeStatus({ cwd });
  if (!tree.available) return [];
  const seen = new Set();
  const out = [];
  for (const f of [...tree.staged, ...tree.unstaged]) {
    if (!/\.m?js$/.test(f)) continue;
    if (f.includes("..") || f.startsWith("/")) continue;
    if (seen.has(f)) continue;
    seen.add(f);
    try {
      const full = resolve(cwd, f);
      if (full !== cwd && !full.startsWith(`${cwd}/`)) continue;
      if (!existsSync(full) || !statSync(full).isFile()) continue; // deleted files: skip
    } catch {
      continue;
    }
    out.push(f);
    if (out.length >= cap) break;
  }
  return out;
}

export function buildVerifyCommands({ full = false, checkOnly = false } = {}) {
  // Pure command planner (no execution) — the full tier always runs the real
  // suite; --check-only forces the smoke gate even when --full is also passed.
  const mode = full && !checkOnly ? "full" : "smoke";
  const commands =
    mode === "full"
      ? [["git", "diff", "--check"], ["node", "--check", "scripts/orchestrator.mjs"], ["npm", "test"]]
      : [["git", "diff", "--check"], ["node", "--check", "scripts/orchestrator.mjs"]];
  return { mode, commands };
}

export function cmdVerify({ full = false, checkOnly = false, cwd = ROOT } = {}) {
  // Smoke (default, fast) vs full (real suite) — the result is always labeled;
  // smoke is never reported as full test-suite success.
  const { mode, commands } = buildVerifyCommands({ full, checkOnly });
  const changedSelected = [];
  for (const f of changedJsFiles({ cwd })) {
    const argv = ["node", "--check", f];
    if (!commands.some((c) => c.length === argv.length && c.every((part, i) => argv[i] === part))) {
      commands.push(argv);
      changedSelected.push(f);
    }
  }
  const results = [];
  for (const argv of commands) {
    if (!isAllowedVerify(argv, { root: cwd })) {
      results.push({ argv, ok: false, error: "not in verify allowlist — refused" });
      continue;
    }
    try {
      // argv is an exact allowlisted shape; join is safe (no task text ever flows here).
      const output = execSync(argv.join(" "), { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      results.push({ argv, ok: true, output: output.slice(-2000) });
    } catch (err) {
      results.push({ argv, ok: false, output: String(err.stdout || err.message).slice(-2000) });
    }
  }
  const ok = results.every((r) => r.ok);
  const state = getState();
  state.lastVerifyAt = new Date().toISOString();
  state.lastVerifyResult = ok ? "pass" : "fail"; // preserved contract: pass/fail only
  state.lastVerifyMode = mode; // P0 addition: smoke vs full, additive
  const stored = setState(state);
  let stateConflict = false;
  if (!stored.ok) {
    stateConflict = true;
    results.push({
      argv: ["state", "write"],
      ok: false,
      error: `state conflict on verify record (rev ${stored.currentRev}) — check results above are still valid, re-run verify to record.`,
    });
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const rel = uniqueReportPath(join(AI, "reports", "testing", `verify-${stamp}.md`));
  // R5: the reports dir may not exist on a fresh root — create it (never fail the run on it).
  mkdirSync(p(dirname(rel)), { recursive: true });
  writeFileSync(
    p(rel),
    `# Verification ${stamp} (${mode.toUpperCase()}-ONLY${mode === "smoke" ? " — NOT full-suite evidence" : ""})\n\nResult: ${ok ? "PASS" : "FAIL"} (${mode})\n\nChanged-file syntax checks selected: ${changedSelected.length} (cap 20 per run; \`--full\` runs the real suite regardless)\n\n${results.map((r) => `## \`${r.argv.join(" ")}\`\n\n${r.ok ? "pass" : "FAIL"}\n\n    ${String(r.output || r.error || "").trim().split("\n").slice(-20).join("\n    ")}\n`).join("\n")}`,
  );
  addHistory({
    command: "verify",
    full: mode === "full",
    checkOnly,
    mode,
    ok,
    stateConflict,
    results: results.map((r) => ({ argv: r.argv, ok: r.ok })),
  });
  return { ok, mode, stateConflict, results };
}

export function cmdHistory({ limit = 20 } = {}) {
  return { ok: true, entries: getHistory().slice(-limit) };
}

export function cmdReport(planId, { cwd = ROOT } = {}) {
  const state = getState();
  const target = planId || state.activePlan;
  if (!target || !state.plans[target]) {
    return fail("report requires a plan id (or an active plan): report <plan-id>");
  }
  // P0: report staged changes too — `git diff` alone omits them.
  let diffStat = "";
  try {
    diffStat = execSync("git diff HEAD --stat", { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).slice(0, 4000);
  } catch {
    diffStat = "(git diff unavailable)";
  }
  const tree = getWorkingTreeStatus({ cwd });
  const verifyMode = state.lastVerifyMode || "unknown";
  const plan = state.plans[target];
  const list = (files, cap = 30) =>
    files.length
      ? [...files.slice(0, cap).map((f) => `- \`${f}\``), ...(files.length > cap ? [`- … +${files.length - cap} more`] : [])]
      : ["- none"];
  const body = [
    `# Implementation report: ${plan.title}`,
    ``,
    `- Plan: \`${PLANS_DIR}/${target}.md\``,
    `- Task: ${plan.taskId}`,
    `- Status: ${plan.status}`,
    `- Generated: ${new Date().toISOString()}`,
    `- Last verification: ${state.lastVerifyAt || "none"} (${state.lastVerifyResult || "unknown"}${verifyMode !== "unknown" ? `, mode: ${verifyMode}` : ""})`,
    ...(verifyMode === "smoke"
      ? [`- NOTE: last verification was smoke-only (whitespace + syntax). It is NOT full test-suite evidence.`]
      : []),
    ``,
    `## Files changed (working tree, staged + unstaged vs HEAD)`,
    ``,
    "```",
    diffStat.trim() || "(no changes)",
    "```",
    ``,
    `## Working-tree state (staged / unstaged / untracked / deleted)`,
    ``,
    tree.available
      ? [
          `- Staged (${tree.staged.length}):`,
          ...list(tree.staged),
          ``,
          `- Unstaged (${tree.unstaged.length}):`,
          ...list(tree.unstaged),
          ``,
          `- Untracked (${tree.untracked.length}):`,
          ...list(tree.untracked),
          ``,
          `- Deleted (${tree.deleted.length}):`,
          ...list(tree.deleted),
          ``,
        ].join("\n")
      : `- (git status unavailable — tree state could not be audited)`,
    ``,
    `## Outstanding issues`,
    ``,
    ...state.blockers.map((b) => `- BLOCKED: ${b}`),
    ...(state.blockers.length ? [] : ["- none recorded"]),
    ``,
  ].join("\n");
  const stamp = new Date().toISOString().slice(0, 10);
  const rel = uniqueReportPath(join(AI, "reports", "implementation", `${target}-${stamp}.md`));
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
  const stored = setState(state);
  if (!stored.ok) {
    return fail(
      `state conflict: orchestrator-state.json changed while resuming (rev ${stored.currentRev}). Re-run resume; no application code was touched.`,
    );
  }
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
  const flags = { json: false, yes: false, full: false, resume: false, checkOnly: false, title: null, allowDirty: null };
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") flags.json = true;
    else if (a === "--yes") flags.yes = true;
    else if (a === "--full") flags.full = true;
    else if (a === "--resume") flags.resume = true;
    else if (a === "--check-only") flags.checkOnly = true;
    else if (a === "--allow-dirty") {
      const next = rest[i + 1];
      flags.allowDirty = next && !next.startsWith("--") ? rest[++i] : true;
    } else if (a === "--title" && rest[i + 1]) flags.title = rest[++i];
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
                     refuses a dirty working tree unless --allow-dirty "<reason>" is passed (reason is recorded)
  verify [--full]      allowlisted checks only: smoke gate by default (whitespace + syntax of changed files,
                     max 20 changed files per run; --full runs the real unit suite (npm test)). --check-only forces smoke.
                     Results are labeled smoke/full — smoke is never full-suite evidence.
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
    case "run": result = out(cmdRun(positional[0], { resume: flags.resume, allowDirty: flags.allowDirty }), json); break;
    case "verify": result = out(cmdVerify({ full: flags.full, checkOnly: flags.checkOnly }), json); break;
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
