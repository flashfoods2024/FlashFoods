#!/usr/bin/env node
// Machine check for the Delivery Pipeline acceptance criteria.
//
// Reads .AI/DELIVERY_ACCEPTANCE.json, runs each selected criterion command,
// prints the RAW command output (never a summary), and exits non-zero when any
// selected non-deferred criterion does not show its expected pass signal.
//
// Usage:
//   node scripts/check-goal.mjs                 # all non-deferred criteria
//   node scripts/check-goal.mjs --phase 2       # criteria for one phase
//   node scripts/check-goal.mjs --id C2,C4      # selected criteria
//   node scripts/check-goal.mjs --list          # list criteria, run nothing
//   node scripts/check-goal.mjs --include-deferred
//
// No new dependencies: Node built-ins only.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ACCEPTANCE_PATH = path.join(ROOT, ".AI", "DELIVERY_ACCEPTANCE.json");
const COMMAND_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_OUTPUT_BYTES = 100 * 1024 * 1024;

function fail(message) {
  console.error(`check-goal: ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = { phase: null, ids: null, list: false, includeDeferred: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") options.list = true;
    else if (arg === "--include-deferred") options.includeDeferred = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/check-goal.mjs [--phase <n|final>] [--id C1,C2] [--list] [--include-deferred]",
      );
      process.exit(0);
    } else if (arg === "--phase") {
      options.phase = argv[++i] ?? "";
    } else if (arg.startsWith("--phase=")) {
      options.phase = arg.slice("--phase=".length);
    } else if (arg === "--id") {
      options.ids = String(argv[++i] ?? "")
        .split(",")
        .map((value) => value.trim().toUpperCase())
        .filter(Boolean);
    } else if (arg.startsWith("--id=")) {
      options.ids = arg
        .slice("--id=".length)
        .split(",")
        .map((value) => value.trim().toUpperCase())
        .filter(Boolean);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function loadAcceptance() {
  if (!fs.existsSync(ACCEPTANCE_PATH)) {
    fail(`missing ${path.relative(ROOT, ACCEPTANCE_PATH)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(ACCEPTANCE_PATH, "utf8"));
  } catch (error) {
    fail(`cannot parse ${path.relative(ROOT, ACCEPTANCE_PATH)}: ${error.message}`);
  }
  if (!parsed || !Array.isArray(parsed.criteria) || parsed.criteria.length === 0) {
    fail("acceptance file has no criteria array");
  }
  for (const criterion of parsed.criteria) {
    for (const field of [
      "id",
      "description",
      "command",
      "phase",
      "deferred",
      "expectedPassSignal",
    ]) {
      if (criterion[field] === undefined || criterion[field] === "") {
        fail(`criterion ${criterion.id || "<no id>"} is missing field: ${field}`);
      }
    }
  }
  return parsed;
}

function missingTestFiles(command) {
  const matches = String(command).match(/tests\/unit\/[^\s"'|]+\.test\.js/g) || [];
  return [...new Set(matches)].filter(
    (file) => !fs.existsSync(path.join(ROOT, file)),
  );
}

function runCommand(command) {
  const result = spawnSync(command, {
    cwd: ROOT,
    shell: true,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  const stdout = result.stdout || "";
  const stderr = result.stderr || "";
  const output = `${stdout}${stderr}`;
  return {
    status: result.status,
    signal: result.signal || null,
    error: result.error || null,
    output,
  };
}

// C13 is the full-suite gate: the expected pass signal is "fail 2" and the
// failing-test locations must be EXACTLY the deferred Category Timings tests.
function checkFullSuiteGate(output, expectedPassSignal, deferredFailures) {
  const problems = [];
  if (!output.includes(expectedPassSignal)) {
    problems.push(`expected signal "${expectedPassSignal}" not found in raw output`);
  }
  const locations = new Set();
  const locationPattern = /test at (tests\/unit\/[^\s:]+):(\d+):\d+/g;
  let match;
  while ((match = locationPattern.exec(output)) !== null) {
    locations.add(`${match[1]}:${match[2]}`);
  }
  const allowed = new Set(deferredFailures || []);
  for (const required of allowed) {
    if (!locations.has(required)) {
      problems.push(`deferred failure not reported: ${required}`);
    }
  }
  for (const found of locations) {
    if (!allowed.has(found)) {
      problems.push(`BLOCKER: unexpected failing test: ${found}`);
    }
  }
  if (locations.size === 0 && allowed.size > 0) {
    problems.push("BLOCKER: no failing test locations found in raw output");
  }
  return problems;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const acceptance = loadAcceptance();
  const deferredFailures = Array.isArray(acceptance.deferredFailures)
    ? acceptance.deferredFailures
    : [];

  let selected = acceptance.criteria;
  if (options.phase !== null) {
    selected = selected.filter(
      (criterion) => String(criterion.phase) === String(options.phase),
    );
  }
  if (options.ids) {
    selected = selected.filter((criterion) =>
      options.ids.includes(String(criterion.id).toUpperCase()),
    );
  }
  if (!options.includeDeferred) {
    selected = selected.filter((criterion) => criterion.deferred !== true);
  }

  if (options.list) {
    for (const criterion of selected) {
      console.log(
        `${criterion.id} [phase ${criterion.phase}]${criterion.deferred ? " (deferred)" : ""} — ${criterion.description}`,
      );
      console.log(`  command: ${criterion.command}`);
      console.log(`  expectedPassSignal: ${criterion.expectedPassSignal}`);
    }
    console.log(`\n${selected.length} criteria`);
    return;
  }

  if (selected.length === 0) {
    fail("no criteria matched the selected filters");
  }

  const results = [];
  for (const criterion of selected) {
    console.log(`\n=== ${criterion.id} (phase ${criterion.phase}) ===`);
    console.log(`description: ${criterion.description}`);
    console.log(`$ ${criterion.command}`);

    const missing = missingTestFiles(criterion.command);
    if (missing.length > 0) {
      console.log(
        `RESULT ${criterion.id}: not-implemented — missing ${missing.join(", ")}`,
      );
      results.push({ id: criterion.id, status: "not-implemented", problems: [] });
      continue;
    }

    const run = runCommand(criterion.command);
    process.stdout.write(run.output);
    if (run.output && !run.output.endsWith("\n")) console.log("");

    const problems = [];
    const failSignal = /^fail (\d+)$/.exec(String(criterion.expectedPassSignal).trim());
    const expectedFailCount = failSignal ? Number(failSignal[1]) : 0;
    if (run.error) problems.push(`spawn error: ${run.error.message}`);
    if (run.signal) problems.push(`terminated by signal: ${run.signal}`);
    if (expectedFailCount > 0) {
      if (run.status !== 1) {
        problems.push(
          `exit code: ${run.status} (expected 1 for ${criterion.expectedPassSignal})`,
        );
      }
    } else if (run.status !== 0) {
      problems.push(`exit code: ${run.status}`);
    }
    if (!run.output.includes(criterion.expectedPassSignal)) {
      problems.push(
        `expected signal "${criterion.expectedPassSignal}" not found in raw output`,
      );
    }
    if (criterion.command.includes("--test-name-pattern")) {
      const testsMatch = /(?:^|\n)\s*(?:ℹ|#)\s*tests\s+(\d+)/.exec(run.output);
      if (testsMatch && Number(testsMatch[1]) === 0) {
        problems.push(
          "pattern matched no tests — criterion not actually covered",
        );
      }
    }
    if (String(criterion.id).toUpperCase() === "C13") {
      problems.push(
        ...checkFullSuiteGate(run.output, criterion.expectedPassSignal, deferredFailures),
      );
    }

    const passed = problems.length === 0;
    console.log(
      `RESULT ${criterion.id}: ${passed ? "PASS" : "FAIL"}` +
        (passed ? "" : ` — ${problems.join("; ")}`),
    );
    results.push({ id: criterion.id, status: passed ? "pass" : "fail", problems });
  }

  const passed = results.filter((result) => result.status === "pass");
  const failed = results.filter((result) => result.status === "fail");
  const notImplemented = results.filter(
    (result) => result.status === "not-implemented",
  );
  console.log("\n=== SUMMARY ===");
  for (const result of results) {
    console.log(`${result.id}: ${result.status}`);
  }
  console.log(
    `pass ${passed.length} / fail ${failed.length} / not-implemented ${notImplemented.length} / total ${results.length}`,
  );
  console.log(
    JSON.stringify({
      pass: passed.length,
      fail: failed.length,
      notImplemented: notImplemented.length,
      total: results.length,
    }),
  );
  if (failed.length > 0) process.exitCode = 1;
}

main();
