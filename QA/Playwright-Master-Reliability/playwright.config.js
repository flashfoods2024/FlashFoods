// @ts-check
import { defineConfig, devices } from "@playwright/test";

// Isolated browser QA for the Master Reliability fix. The webServer command
// owns an in-memory MongoDB and disables every external integration; it never
// reads the configured production MONGO_URI.
const PORT = Number(process.env.QA_PORT || 3135);

export default defineConfig({
  testDir: ".",
  testMatch: "master-reliability.spec.js",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "./artifacts/test-results",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    headless: true,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    video: "off",
    screenshot: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node harness/qa-master-reliability-server.mjs",
    env: { QA_PORT: String(PORT) },
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
