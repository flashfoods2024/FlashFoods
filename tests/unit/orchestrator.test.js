import test from "node:test";
import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, existsSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { once } from "node:events";

// The orchestrator resolves the repo root from FF_ROOT, so tests run against
// a scratch directory and never touch the real .AI/ state.
const scratch = mkdtempSync(join(tmpdir(), "ff-orch-"));
// Seed the minimum config init validates, so the scratch root is "valid".
writeFileSync(
  join(scratch, "package.json"),
  JSON.stringify({ scripts: { test: "node --test", "test:unit": "node --test" } }),
);
process.env.FF_ROOT = scratch;
// Real repo root (this file lives at <root>/tests/unit/) — used only as the
// working directory for verify's allowlisted commands.
const REAL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const orch = await import("../../scripts/orchestrator.mjs");

test("parseArgs routes commands and flags", () => {
  const parsed = orch.parseArgs(["plan", "hello world", "--title", "Hi", "--json"]);
  assert.equal(parsed.command, "plan");
  assert.deepEqual(parsed.positional, ["hello world"]);
  assert.equal(parsed.flags.title, "Hi");
  assert.equal(parsed.flags.json, true);
});

test("parseArgs rejects unknown flags and unknown commands are reported", () => {
  assert.match(orch.parseArgs(["status", "--bogus"]).error, /unknown flag/);
  assert.ok(orch.COMMANDS.includes("verify"));
  assert.ok(!orch.COMMANDS.includes("deploy"));
});

test("init creates the full structure and is idempotent", () => {
  const first = orch.cmdInit();
  assert.equal(first.ok, true);
  for (const d of ["state", "plans/active", "tasks/pending", "reports/scans", "templates"]) {
    assert.ok(existsSync(join(scratch, ".AI", ...d.split("/"))), d);
  }
  const second = orch.cmdInit();
  assert.equal(second.ok, true);
  assert.deepEqual(second.created, []);
});

test("plan saves a document without touching application code", () => {
  const res = orch.cmdPlan("Vendor analytics dashboard with CSV export", { title: "Vendor Analytics" });
  assert.equal(res.ok, true);
  assert.match(res.taskId, /^T-\d{8}-\d{2}$/);
  const doc = readFileSync(join(scratch, res.file), "utf8");
  assert.match(doc, /Vendor analytics dashboard/);
  assert.match(doc, /Planning only/);
  assert.match(doc, /vendor-analytics|vendor-profile/);
});

test("plan refuses an empty requirement", () => {
  assert.equal(orch.cmdPlan("   ").ok, false);
});

test("run opens a handoff, blocks duplicates, resumes explicitly", () => {
  const planned = orch.cmdPlan("Second task for run checks", { title: "Run Guard" });
  const planId = planned.plan;
  const first = orch.cmdRun(planId);
  assert.equal(first.ok, true);
  assert.ok(existsSync(join(scratch, first.handoff)));
  const dup = orch.cmdRun(planId);
  assert.equal(dup.ok, false);
  assert.match(dup.error, /already in-progress/);
  const resumed = orch.cmdRun(planId, { resume: true });
  assert.equal(resumed.ok, true);
  assert.equal(orch.cmdRun("no-such-plan").ok, false);
});

test("resume restores the last incomplete plan", () => {
  const res = orch.cmdResume();
  assert.equal(res.ok, true);
  assert.ok(res.plan);
  assert.match(res.planPreview, /Requirement/);
});

test("verify allowlist refuses arbitrary commands", () => {
  assert.equal(orch.isAllowedVerify(["rm", "-rf", "."]), false);
  assert.equal(orch.isAllowedVerify(["npm", "run", "test:unit"]), true);
  assert.equal(orch.isAllowedVerify(["node", "--check", "scripts/orchestrator.mjs"]), true);
  assert.equal(orch.isAllowedVerify(["node", "--check", "server.js"]), false);
});

test("verify --check-only runs real commands and records history", () => {
  const res = orch.cmdVerify({ full: false, cwd: REAL_ROOT });
  assert.equal(typeof res.ok, "boolean");
  for (const r of res.results) assert.equal(r.ok, true);
  const history = orch.cmdHistory({ limit: 50 });
  assert.ok(history.entries.some((e) => e.command === "verify"));
});

test("report generates a structured file from state", () => {
  const status = orch.cmdStatus();
  const planId = status.activePlan;
  const rep = orch.cmdReport(planId);
  assert.equal(rep.ok, true);
  const body = readFileSync(join(scratch, rep.report), "utf8");
  assert.match(body, /Files changed/);
  assert.match(body, /Outstanding issues/);
});

test("scan inventories the scratch root without secrets", () => {
  const res = orch.cmdScan();
  assert.equal(res.ok, true);
  assert.ok(existsSync(join(scratch, res.report)));
  assert.ok(!JSON.stringify(res).match(/SESSION_SECRET|RAZORPAY_KEY_SECRET/));
});

// ---------------- P0 safety regression tests (scratch git repos only) ----------------

function initGitRepo() {
  const repo = mkdtempSync(join(tmpdir(), "ff-git-"));
  execSync("git init -q", { cwd: repo });
  return repo;
}

test("P0: task ids are never reused after a plan is deleted", () => {
  const a = orch.cmdPlan("P0 probe alpha", { title: "P0 Uniqueness Alpha" });
  const b = orch.cmdPlan("P0 probe beta", { title: "P0 Uniqueness Beta" });
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.taskId, b.taskId);
  const state = orch.getState();
  delete state.plans[b.plan];
  assert.equal(orch.setState(state).ok, true);
  const c = orch.cmdPlan("P0 probe gamma", { title: "P0 Uniqueness Gamma" });
  assert.ok(c.ok);
  assert.ok(c.taskId !== a.taskId && c.taskId !== b.taskId, `reused id: ${c.taskId}`);
});

test("P0: corrupt state is quarantined, never silently defaulted", () => {
  const rel = join(".AI", "state", "p0-probe-corrupt.json");
  writeFileSync(join(scratch, rel), "{ not json!!!");
  const fallback = { marker: true };
  assert.deepEqual(orch.loadJson(rel, fallback), fallback);
  assert.ok(!existsSync(join(scratch, rel)), "corrupt file removed from the live path");
  const quarantined = readdirSync(join(scratch, ".AI", "state")).filter(
    (f) => f.startsWith("p0-probe-corrupt") && f.endsWith(".bak"),
  );
  assert.equal(quarantined.length, 1);
  unlinkSync(join(scratch, ".AI", "state", quarantined[0]));
});

test("P0: concurrent state writes conflict instead of overwriting", () => {
  const s1 = orch.getState();
  const s2 = orch.getState();
  s1.blockers = [...(s1.blockers || []), "p0-holder"];
  assert.equal(orch.setState(s1).ok, true);
  s2.blockers = [...(s2.blockers || []), "p0-loser"];
  const second = orch.setState(s2);
  assert.equal(second.ok, false);
  assert.equal(second.conflict, true);
  const fresh = orch.getState();
  assert.ok(fresh.blockers.includes("p0-holder"));
  assert.ok(!fresh.blockers.includes("p0-loser"));
  fresh.blockers = fresh.blockers.filter((b) => b !== "p0-holder");
  assert.equal(orch.setState(fresh).ok, true);
});

test("P0: git audit sees staged, unstaged, untracked and deleted files", () => {
  const repo = initGitRepo();
  writeFileSync(join(repo, "victim.mjs"), "export const x = 1;\n");
  writeFileSync(join(repo, "tracked.txt"), "v1\n");
  execSync("git add victim.mjs tracked.txt", { cwd: repo });
  execSync('git -c user.email=p0@t -c user.name=p0 commit -qm seed', { cwd: repo });
  unlinkSync(join(repo, "victim.mjs")); // unstaged deletion
  writeFileSync(join(repo, "tracked.txt"), "v2\n"); // unstaged modification
  writeFileSync(join(repo, "new-untracked.mjs"), "export const y = 2;\n");
  writeFileSync(join(repo, "staged-add.txt"), "staged\n");
  execSync("git add staged-add.txt", { cwd: repo });
  const before = orch.getWorkingTreeStatus({ cwd: repo });
  assert.equal(before.available, true);
  assert.ok(before.unstaged.includes("victim.mjs"), "unstaged deletion visible");
  assert.ok(before.deleted.includes("victim.mjs"));
  assert.ok(before.untracked.includes("new-untracked.mjs"));
  assert.ok(before.staged.includes("staged-add.txt"));
  assert.equal(before.dirty, true);
  execSync("git add -A", { cwd: repo });
  const after = orch.getWorkingTreeStatus({ cwd: repo });
  assert.ok(after.staged.includes("victim.mjs"), "staged deletion visible (old report missed this)");
  assert.ok(after.deleted.includes("victim.mjs"));
  const elsewhere = mkdtempSync(join(tmpdir(), "ff-nogit-"));
  assert.equal(orch.getWorkingTreeStatus({ cwd: elsewhere }).available, false);
});

test("P0: dirty guard blocks runs without an explicit override", () => {
  const dirty = { available: true, staged: ["server.js"], unstaged: [], untracked: [], deleted: ["server.js"], dirty: true };
  const blocked = orch.checkDirtyGuard(dirty, null);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /--allow-dirty/);
  assert.equal(orch.checkDirtyGuard(dirty, "").ok, false);
  assert.equal(orch.checkDirtyGuard(dirty, "p0 test reason").ok, true);
  assert.equal(orch.checkDirtyGuard(dirty, true).override, true);
  assert.equal(
    orch.checkDirtyGuard({ available: false, dirty: false, staged: [], unstaged: [], untracked: [], deleted: [] }, null).ok,
    true,
  );
});

test("P0: run refuses a dirty tree without override and records the override", () => {
  const repo = initGitRepo();
  writeFileSync(join(repo, "note.txt"), "dirty\n");
  const plan = orch.cmdPlan("P0 run dirty guard probe", { title: "P0 Run Dirty" });
  assert.ok(plan.ok);
  const blocked = orch.cmdRun(plan.plan, { cwd: repo });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /--allow-dirty/);
  const allowed = orch.cmdRun(plan.plan, { allowDirty: "p0 test", cwd: repo });
  assert.equal(allowed.ok, true);
  const entry = [...orch.cmdHistory({ limit: 50 }).entries]
    .reverse()
    .find((e) => e.command === "run" && e.plan === plan.plan && e.dirtyOverride);
  assert.ok(entry, "override recorded in history");
  assert.equal(entry.dirtyReason, "p0 test");
});

test("P0: smoke and full verification are labeled and distinct", () => {
  const smoke = orch.buildVerifyCommands({});
  assert.equal(smoke.mode, "smoke");
  assert.deepEqual(smoke.commands, [
    ["git", "diff", "--check"],
    ["node", "--check", "scripts/orchestrator.mjs"],
  ]);
  const full = orch.buildVerifyCommands({ full: true });
  assert.equal(full.mode, "full");
  assert.ok(full.commands.some((c) => c.join(" ") === "npm test"), "full runs the real suite");
  assert.equal(orch.buildVerifyCommands({ full: true, checkOnly: true }).mode, "smoke");
});

test("P0: verify allowlist permits only safe in-repo syntax checks", () => {
  writeFileSync(join(scratch, "probe-check.mjs"), "export const x = 1;\n");
  assert.equal(orch.isAllowedVerify(["node", "--check", "probe-check.mjs"]), true);
  assert.equal(orch.isAllowedVerify(["npm", "test"]), true);
  for (const bad of [
    ["node", "--check", "../evil.mjs"],
    ["node", "--check", "/abs/x.mjs"],
    ["node", "--check", "a.mjs; rm -rf ."],
    ["node", "--check", "a|b.mjs"],
    ["node", "--check", "probe.txt"],
    ["node", "--check", "missing-xyz.mjs"],
    ["rm", "-rf", "."],
  ]) {
    assert.equal(orch.isAllowedVerify(bad), false, bad.join(" "));
  }
});

test("P0: smoke verify records its mode and never claims full-suite success", () => {
  const res = orch.cmdVerify({ full: false, cwd: REAL_ROOT });
  assert.equal(res.mode, "smoke");
  assert.equal(typeof res.ok, "boolean");
  for (const r of res.results) {
    if (r.argv.join(" ") !== "state write") assert.equal(r.ok, true);
  }
  const entry = [...orch.cmdHistory({ limit: 50 }).entries]
    .reverse()
    .find((e) => e.command === "verify");
  assert.equal(entry.mode, "smoke");
  assert.equal(orch.cmdStatus().lastVerifyMode, "smoke");
});

test("P0: reports account for staged deletions and never overwrite same-day files", () => {
  const rel1 = orch.uniqueReportPath(join(".AI", "reports", "testing", "p0-unique.md"));
  writeFileSync(join(scratch, rel1), "one");
  const rel2 = orch.uniqueReportPath(join(".AI", "reports", "testing", "p0-unique.md"));
  assert.notEqual(rel1, rel2);
  const repo = initGitRepo();
  writeFileSync(join(repo, "gone.mjs"), "export const g = 1;\n");
  execSync("git add gone.mjs", { cwd: repo });
  execSync('git -c user.email=p0@t -c user.name=p0 commit -qm seed', { cwd: repo });
  unlinkSync(join(repo, "gone.mjs"));
  execSync("git add -A", { cwd: repo }); // staged deletion — invisible to `git diff --stat`
  const plan = orch.cmdPlan("P0 report staged deletion probe", { title: "P0 Report Staged" });
  assert.ok(plan.ok);
  const rep = orch.cmdReport(plan.plan, { cwd: repo });
  assert.ok(rep.ok);
  const body = readFileSync(join(scratch, rep.report), "utf8");
  assert.match(body, /gone\.mjs/);
  assert.match(body, /Deleted/);
});

test("P0: --allow-dirty and --check-only flags are parsed", () => {
  assert.equal(orch.parseArgs(["run", "p", "--allow-dirty", "p0 reason"]).flags.allowDirty, "p0 reason");
  assert.equal(orch.parseArgs(["run", "p", "--allow-dirty"]).flags.allowDirty, true);
  const v = orch.parseArgs(["verify", "--full", "--check-only"]);
  assert.equal(v.flags.full, true);
  assert.equal(v.flags.checkOnly, true);
});

// ---------------- R1–R6 remediation tests (scratch only) ----------------

async function waitForFile(path, timeoutMs = 10000) {
  const t0 = Date.now();
  for (;;) {
    try {
      readFileSync(path);
      return true;
    } catch {
      if (Date.now() - t0 > timeoutMs) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

test("R1: lock is reentrant in-process and released afterwards", () => {
  const r = orch.withStateLock(() => orch.withStateLock(() => ({ ok: true, inner: true })));
  assert.deepEqual(r, { ok: true, inner: true });
  assert.ok(!existsSync(join(scratch, ".AI", "state", ".lock")), "lock dir removed after release");
});

test("R1: live lock owner is never reclaimed; waiter times out cleanly", async () => {
  const holderPath = join(scratch, "holder-live.mjs");
  const readyPath = join(scratch, "holder-live.ready");
  const donePath = join(scratch, "holder-live.done");
  const orchUrl = pathToFileURL(join(REAL_ROOT, "scripts", "orchestrator.mjs")).href;
  writeFileSync(holderPath, [
    `const o = await import(${JSON.stringify(orchUrl)});`,
    `const fs = await import("node:fs");`,
    `const r = o.acquireStateLock({ timeoutMs: 5000 });`,
    `if (!r.ok) { process.exit(2); }`,
    `fs.writeFileSync(${JSON.stringify(readyPath)}, "ready");`,
    `await new Promise((res) => setTimeout(res, 3000));`,
    `o.releaseStateLock();`,
    `fs.writeFileSync(${JSON.stringify(donePath)}, "done");`,
  ].join("\n"));
  const child = spawn(process.execPath, [holderPath], {
    env: { ...process.env, FF_ROOT: scratch },
    stdio: "ignore",
  });
  try {
    assert.ok(await waitForFile(readyPath), "holder acquired the lock");
    const refused = orch.acquireStateLock({ timeoutMs: 800 });
    assert.equal(refused.ok, false);
    assert.equal(refused.timeout, true);
    const meta = JSON.parse(readFileSync(join(scratch, ".AI", "state", ".lock", "owner.json"), "utf8"));
    assert.equal(meta.pid, child.pid, "lock still owned by the live holder");
    assert.ok(await waitForFile(donePath, 10000), "holder finished and released");
    const after = orch.acquireStateLock({ timeoutMs: 5000 });
    assert.equal(after.ok, true);
    orch.releaseStateLock();
    assert.ok(!existsSync(join(scratch, ".AI", "state", ".lock")));
  } finally {
    try { child.kill("SIGKILL"); } catch { /* already exited */ }
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  }
});

test("R1: crashed holder is recovered after the crash grace period", async () => {
  const holderPath = join(scratch, "holder-crash.mjs");
  const readyPath = join(scratch, "holder-crash.ready");
  const orchUrl = pathToFileURL(join(REAL_ROOT, "scripts", "orchestrator.mjs")).href;
  writeFileSync(holderPath, [
    `const o = await import(${JSON.stringify(orchUrl)});`,
    `const fs = await import("node:fs");`,
    `const r = o.acquireStateLock({ timeoutMs: 5000 });`,
    `if (!r.ok) { process.exit(2); }`,
    `fs.writeFileSync(${JSON.stringify(readyPath)}, "ready");`,
    `await new Promise((res) => setTimeout(res, 30000));`,
  ].join("\n"));
  const child = spawn(process.execPath, [holderPath], {
    env: { ...process.env, FF_ROOT: scratch },
    stdio: "ignore",
  });
  assert.ok(await waitForFile(readyPath), "holder acquired the lock");
  child.kill("SIGKILL");
  if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  const t0 = Date.now();
  let acquired = null;
  while (Date.now() - t0 < 15000) {
    acquired = orch.acquireStateLock({ timeoutMs: 500 });
    if (acquired.ok) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(acquired && acquired.ok, "crashed lock reclaimed");
  orch.releaseStateLock();
  const s = orch.getState();
  assert.ok(typeof s.rev === "number", "state readable after crash recovery");
});

test("R1: stale lock with a dead owner is reclaimed", () => {
  const dir = join(scratch, ".AI", "state", ".lock");
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* start clean */ }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid: 2147483647, at: Date.now() - 120000 }) + "\n");
  const r = orch.acquireStateLock({ timeoutMs: 3000 });
  assert.equal(r.ok, true, "dead-owner lock reclaimed");
  const meta = JSON.parse(readFileSync(join(dir, "owner.json"), "utf8"));
  assert.equal(meta.pid, process.pid);
  orch.releaseStateLock();
  assert.ok(!existsSync(dir));
});

test("R3: duplicate plan creation is refused, never overwritten", () => {
  const first = orch.cmdPlan("R3 duplicate probe requirement", { title: "R3 Duplicate Probe" });
  assert.ok(first.ok);
  const before = readFileSync(join(scratch, first.file), "utf8");
  const second = orch.cmdPlan("R3 duplicate probe requirement", { title: "R3 Duplicate Probe" });
  assert.equal(second.ok, false);
  assert.match(second.error, /already exists/);
  assert.equal(readFileSync(join(scratch, first.file), "utf8"), before, "existing plan doc untouched");
});

test("R3: orphaned plan file is quarantined and recovered, not overwritten", () => {
  const day = new Date().toISOString().slice(0, 10);
  const orphanRel = join(".AI", "plans", "active", `r3-orphan-probe-${day}.md`);
  writeFileSync(join(scratch, orphanRel), "# stale orphan from an interrupted run\n");
  const r = orch.cmdPlan("R3 orphan probe requirement", { title: "R3 Orphan Probe" });
  assert.ok(r.ok, r.error || "planned");
  assert.ok(r.recoveredOrphan, "recovery recorded");
  assert.ok(existsSync(join(scratch, r.recoveredOrphan)), "orphan preserved as backup");
  assert.ok(existsSync(join(scratch, r.file)), "fresh plan written");
  assert.match(readFileSync(join(scratch, r.file), "utf8"), /R3 Orphan Probe/);
});

test("R4: changed-file detection resolves against the target tree", () => {
  const repo = mkdtempSync(join(tmpdir(), "ff-r4-"));
  execSync("git init -q", { cwd: repo });
  writeFileSync(join(repo, "mod.mjs"), "export const a = 1;\n");
  writeFileSync(join(repo, "data.json"), "{}\n");
  writeFileSync(join(repo, "gone.mjs"), "export const g = 1;\n");
  execSync("git add -A", { cwd: repo });
  execSync("git -c user.email=t@t -c user.name=t commit -qm seed", { cwd: repo });
  writeFileSync(join(repo, "mod.mjs"), "export const a = 2;\n");
  unlinkSync(join(repo, "gone.mjs"));
  writeFileSync(join(repo, "data.json"), '{"x":1}\n');
  assert.deepEqual(orch.changedJsFiles({ cwd: repo }), ["mod.mjs"]);
  assert.equal(orch.isAllowedVerify(["node", "--check", "mod.mjs"], { root: repo }), true);
  assert.equal(orch.isAllowedVerify(["node", "--check", "mod.mjs"]), false);
});

test("R5: verification works on a fresh root without prior initialization", () => {
  const fresh = join(scratch, ".AI", "reports", "testing");
  rmSync(fresh, { recursive: true, force: true });
  const repo = mkdtempSync(join(tmpdir(), "ff-r5-"));
  execSync("git init -q", { cwd: repo });
  const res = orch.cmdVerify({ cwd: repo });
  assert.equal(res.mode, "smoke");
  const reports = readdirSync(fresh).filter((f) => f.startsWith("verify-") && f.endsWith(".md"));
  assert.equal(reports.length, 1, "report dir recreated and report written");
  assert.match(readFileSync(join(fresh, reports[0]), "utf8"), /SMOKE-ONLY/);
});

test("R6: stale write-tmps are swept, live owners and the lock are spared", () => {
  const dir = join(scratch, ".AI", "state");
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  const staleDead = join(dir, "probe.json.tmp-2147483647-1");
  const staleSelf = join(dir, `probe.json.tmp-${process.pid}-1`);
  const freshSelf = join(dir, `probe2.json.tmp-${process.pid}-${Date.now()}`);
  const staleLive = join(dir, "probe3.json.tmp-1-1"); // pid 1 is alive; age alone must not condemn it
  for (const f of [staleDead, staleSelf, freshSelf, staleLive]) writeFileSync(f, "{}");
  for (const f of [staleDead, staleSelf, staleLive]) utimesSync(f, old, old);
  const lockDir = join(dir, ".lock");
  mkdirSync(lockDir, { recursive: true });
  orch.saveJson(".AI/state/probe-tmp.json", { a: 1 });
  assert.ok(!existsSync(staleDead), "stale dead-owner tmp removed");
  assert.ok(!existsSync(staleSelf), "stale own tmp removed");
  assert.ok(existsSync(freshSelf), "fresh tmp spared");
  assert.ok(existsSync(staleLive), "old tmp of a live pid spared");
  assert.ok(existsSync(lockDir), "lock dir never touched");
  rmSync(lockDir, { recursive: true, force: true });
  for (const f of [freshSelf, staleLive]) unlinkSync(f);
});
