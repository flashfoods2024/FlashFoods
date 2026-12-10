import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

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
