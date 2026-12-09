import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { MenuItem } from "../../models/MenuItem.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const QA_DIR = path.join(ROOT, "QA", "Playwright-Master-Reliability");
const SHOTS = path.join(QA_DIR, "screenshots");
const fixture = JSON.parse(
  fs.readFileSync(path.join(QA_DIR, "artifacts", "fixture.json"), "utf8"),
);

const { ids, slugs, emails } = fixture;
const shot = async (page, folder, name) => {
  const dir = path.join(SHOTS, folder);
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
};

const card = (page, orderId) =>
  page.locator(`.vendor-order-card[data-order-id="${orderId}"]`);

async function login(page, email, expected = /\/vendor\/orders\/pending/) {
  await page.goto("/login");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', fixture.password);
  await Promise.all([
    page.waitForURL(expected),
    page.click('button[type="submit"]'),
  ]);
}

async function orderStatus(orderId) {
  return (await Order.findById(orderId).lean())?.status;
}

async function noOverflow(page) {
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    size.scrollWidth,
    `horizontal overflow: ${JSON.stringify(size)}`,
  ).toBeLessThanOrEqual(size.innerWidth + 1);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  if (!fixture.mongoUri) throw new Error("QA fixture missing mongoUri");
  await mongoose.connect(fixture.mongoUri);
  fs.mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await mongoose.disconnect();
});

// Every page opened during a test is tracked, including pages created through
// browser.newPage()/context.newPage() inside individual scenarios.
let diagnostics = [];
function trackPage(page) {
  const diag = { page, pageErrors: [], consoleErrors: [], serverErrors: [] };
  page.on("pageerror", (error) => diag.pageErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") diag.consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      diag.serverErrors.push(`${response.status()} ${response.url()}`);
    }
  });
  diagnostics.push(diag);
  return page;
}

test.beforeEach(async ({ browser, page }) => {
  diagnostics = [];
  trackPage(page);

  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => trackPage(await newPage(...args));
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const context = await newContext(...args);
    const contextNewPage = context.newPage.bind(context);
    context.newPage = async (...pageArgs) => trackPage(await contextNewPage(...pageArgs));
    return context;
  };
});

test.afterEach(async () => {
  for (const diag of diagnostics) {
    const label = diag.page.url();
    expect(diag.serverErrors, `5xx responses on ${label}: ${diag.serverErrors.join(", ")}`).toEqual([]);
    expect(diag.pageErrors, `page errors on ${label}: ${diag.pageErrors.join(" | ")}`).toEqual([]);
    const meaningfulConsoleErrors = diag.consoleErrors.filter(
      (text) => !/favicon|Failed to load resource.*(404|400)/i.test(text),
    );
    expect(meaningfulConsoleErrors, `unexpected console errors on ${label}`).toEqual([]);
  }
});

// ---------------------------------------------------------------------------
// A1 — Automation settings visibility and persistence
// ---------------------------------------------------------------------------
test("A1 automation setting shows persisted / unsaved / saved / reloaded state", async ({ browser, page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, emails.vendorD);
  await page.goto("/vendor/menu");

  const toggle = page.locator("#auto-ready-toggle");
  const saved = page.locator("#order-automation-saved-state");
  const unsaved = page.locator("#order-automation-unsaved");

  await expect(toggle).not.toBeChecked();
  await expect(saved).toContainText("OFF");
  await shot(page, "01-automation-settings", "desktop-disabled");

  // Real users tap the styled label; the native input is visually covered.
  await page.locator("#order-automation-form .shop-settings-card__toggle").click();
  await expect(toggle).toBeChecked();
  await expect(unsaved).toContainText("Not saved yet");
  await shot(page, "01-automation-settings", "desktop-unsaved");

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.locator('#order-automation-form button[type="submit"]').click(),
  ]);
  await expect(page.locator("#auto-ready-toggle")).toBeChecked();
  await expect(page.locator("#order-automation-saved-state")).toContainText("ON");
  await shot(page, "01-automation-settings", "desktop-saved");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#auto-ready-toggle")).toBeChecked();
  await expect(page.locator("#order-automation-saved-state")).toContainText("ON");
  await expect(page.locator("#order-automation-unsaved")).toHaveText("");
  await shot(page, "01-automation-settings", "desktop-reloaded");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#auto-ready-toggle")).toBeVisible();
  await noOverflow(page);
  await shot(page, "01-automation-settings", "mobile-saved");

  // Legacy shop: raw document with no orderAutomation field resolves safely OFF.
  const legacyPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await login(legacyPage, emails.vendorL);
  await legacyPage.goto("/vendor/menu");
  await expect(legacyPage.locator("#auto-ready-toggle")).not.toBeChecked();
  await expect(legacyPage.locator("#order-automation-saved-state")).toContainText("OFF");
  await shot(legacyPage, "01-automation-settings", "legacy-disabled");
  await legacyPage.close();
});

// ---------------------------------------------------------------------------
// A2 — Eligibility badges come from the order snapshot
// ---------------------------------------------------------------------------
test("A2 eligibility badge reflects the saved snapshot, not the shop setting", async ({ page }) => {
  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");

  // Startup catch-up: a due, opted-in accepted order was already moved to
  // ready by the boot sweep.
  expect(await orderStatus(ids.eligibleDue)).toBe("ready_for_pickup");

  // Snapshot-true accepted orders show eligibility even before pickup time.
  await expect(card(page, ids.futurePickup)).toContainText("AUTO-READY AT PICKUP");
  await expect(card(page, ids.ineligibleSnapshot)).toContainText("MANUAL READY ONLY");
  await expect(card(page, ids.ineligibleSnapshot)).not.toContainText("AUTO-READY AT PICKUP");

  // Missing pickup time: accepting must persist a false snapshot even though
  // the shop setting is ON. The guard makes the badge manual-only.
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    card(page, ids.paidNoPickup).locator('button:has-text("Accept Order")').click(),
  ]);
  await expect(card(page, ids.paidNoPickup)).toContainText("MANUAL READY ONLY");
  await expect(card(page, ids.paidNoPickup)).not.toContainText("AUTO-READY AT PICKUP");
  const acceptedNoPickup = await Order.findById(ids.paidNoPickup).lean();
  expect(acceptedNoPickup.status).toBe("accepted");
  expect(acceptedNoPickup.orderAutomation.autoReadyAtPickupTime).toBe(false);

  // Turn the shop setting OFF: an already accepted snapshot must not change.
  await page.goto("/vendor/menu");
  await page.locator("#order-automation-form .shop-settings-card__toggle").click();
  await expect(page.locator("#auto-ready-toggle")).not.toBeChecked();
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.locator('#order-automation-form button[type="submit"]').click(),
  ]);
  await page.goto("/vendor/orders/pending");
  await expect(card(page, ids.futurePickup)).toContainText("AUTO-READY AT PICKUP");
  expect((await Order.findById(ids.futurePickup).lean()).orderAutomation.autoReadyAtPickupTime).toBe(true);

  // Restore the shop setting for the workflow test.
  await page.goto("/vendor/menu");
  await page.locator("#order-automation-form .shop-settings-card__toggle").click();
  await expect(page.locator("#auto-ready-toggle")).toBeChecked();
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.locator('#order-automation-form button[type="submit"]').click(),
  ]);
  await page.goto("/vendor/orders/pending");
  await shot(page, "02-automation-eligibility", "desktop-badges");
});

// ---------------------------------------------------------------------------
// A3 — Full auto-ready workflow, exactly-once transition and completion
// ---------------------------------------------------------------------------
test("A3 enabled automation marks a due order ready once and completes", async ({ browser, page }) => {
  test.setTimeout(190_000);
  await Shop.updateOne(
    { _id: ids.shopA },
    { $set: { "orderAutomation.autoReadyAtPickupTime": true } },
  );
  await Order.updateOne(
    { _id: ids.paidAuto },
    {
      $set: {
        status: "paid",
        pickupTime: new Date(Date.now() - 60_000),
        orderAutomation: { autoReadyAtPickupTime: false },
        readyAt: null,
        collectedAt: null,
        pickupMethod: null,
      },
    },
  );

  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    card(page, ids.paidAuto).locator('button:has-text("Accept Order")').click(),
  ]);
  await expect(card(page, ids.paidAuto)).toContainText("AUTO-READY AT PICKUP");
  let accepted = await Order.findById(ids.paidAuto).lean();
  expect(accepted.status).toBe("accepted");
  expect(accepted.orderAutomation.autoReadyAtPickupTime).toBe(true);

  // The real 30-second sweep performs the transition.
  await expect
    .poll(() => orderStatus(ids.paidAuto), { timeout: 75_000 })
    .toBe("ready_for_pickup");
  const ready = await Order.findById(ids.paidAuto).lean();
  expect(ready.readyAt).toBeTruthy();
  expect(ready.pickupMethod).toBeNull();
  await shot(page, "02-automation-eligibility", "auto-ready-ready");

  // A second sweep must not transition or re-stamp it.
  await page.waitForTimeout(31_000);
  const afterSecondSweep = await Order.findById(ids.paidAuto).lean();
  expect(afterSecondSweep.status).toBe("ready_for_pickup");
  expect(afterSecondSweep.readyAt.getTime()).toBe(ready.readyAt.getTime());

  // Ineligible rows stay untouched by the same sweeps.
  expect(await orderStatus(ids.ineligibleSnapshot)).toBe("accepted");
  expect(await orderStatus(ids.futurePickup)).toBe("accepted");

  // Student-facing status and pickup credential.
  const studentPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await login(studentPage, emails.student, /\/$/);
  await studentPage.goto("/orders");
  const studentCard = studentPage
    .locator(".student-order-card")
    .filter({ hasText: "444444" });
  await expect(studentCard).toContainText("Ready for pickup");
  await expect(studentCard).toContainText("444444");
  await shot(studentPage, "02-automation-eligibility", "student-ready");
  await studentPage.close();

  // Manual completion from the card, then an exact duplicate request.
  const stockBefore = (await MenuItem.findById(ids.burger).lean()).inventoryStock;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(card(page, ids.paidAuto)).toContainText("Complete Order");
  await card(page, ids.paidAuto).locator('button:has-text("Complete Order")').click();
  await expect(card(page, ids.paidAuto)).toHaveCount(0);
  const completed = await Order.findById(ids.paidAuto).lean();
  expect(completed.status).toBe("completed");
  expect(completed.pickupMethod).toBe("manual");

  const stockAfter = (await MenuItem.findById(ids.burger).lean()).inventoryStock;
  expect(stockAfter).toBe(stockBefore);

  const duplicate = await page.request.post(`/vendor/orders/${ids.paidAuto}/complete`, {
    headers: { Accept: "application/json" },
  });
  expect(duplicate.status()).toBe(409);
  expect((await MenuItem.findById(ids.burger).lean()).inventoryStock).toBe(stockAfter);
});

// ---------------------------------------------------------------------------
// B1 — Pending Orders structure and action hierarchy
// ---------------------------------------------------------------------------
test("B1 pending cards keep Complete Order primary and verification collapsed", async ({ page }) => {
  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");

  const ready = card(page, ids.readyOtp);
  await expect(ready.locator('button:has-text("Complete Order")')).toBeVisible();
  const disclosure = ready.locator("details.verify-disclosure");
  await expect(disclosure).not.toHaveAttribute("open", /.*/);
  await expect(disclosure.locator('input[name="otp"]')).toBeHidden();
  await expect(disclosure.locator('button:has-text("Verify OTP")')).toBeHidden();

  const global = page.locator("#pickup-verification");
  await expect(global).not.toHaveAttribute("open", /.*/);
  await expect(page.locator(".global-verify-bar input[name=otp]")).toHaveCount(0);
  await expect(page.locator('input[name="otp"]:visible')).toHaveCount(0);

  await shot(page, "03-pending-orders", "desktop-default");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(card(page, ids.readyOtp).locator('button:has-text("Complete Order")')).toBeVisible();
  await noOverflow(page);
  await shot(page, "03-pending-orders", "mobile-default");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await card(page, ids.readyOtp).locator("details.verify-disclosure summary").click();
  await expect(card(page, ids.readyOtp).locator('input[name="otp"]')).toBeVisible();
  await expect(card(page, ids.readyOtp).locator('button:has-text("Verify OTP")')).toBeVisible();
  await shot(page, "04-otp-verification", "desktop-expanded");
});

// ---------------------------------------------------------------------------
// B2 — OTP verification, ownership, replay and payload hygiene
// ---------------------------------------------------------------------------
test("B2 OTP verification is server-authoritative, shop-scoped and replayed safely", async ({ browser, page }) => {
  // Another shop's vendor cannot verify this order.
  const intruder = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await login(intruder, emails.vendorH);
  const unauthorized = await intruder.request.post("/vendor/verify", {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    data: { otp: "666666" },
  });
  expect([403, 404]).toContain(unauthorized.status());
  expect(await orderStatus(ids.readyOtp)).toBe("ready_for_pickup");
  await intruder.close();

  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");
  const ready = card(page, ids.readyOtp);
  await ready.locator("details.verify-disclosure summary").click();

  await ready.locator('input[name="otp"]').fill("000000");
  await ready.locator('button:has-text("Verify OTP")').click();
  await expect(ready.locator(".verify-error")).toContainText(
    /invalid|incorrect|not found|matches that code/i,
  );
  expect(await orderStatus(ids.readyOtp)).toBe("ready_for_pickup");

  await ready.locator('input[name="otp"]').fill("666666");
  await ready.locator('button:has-text("Verify OTP")').click();
  await expect(card(page, ids.readyOtp)).toHaveCount(0);
  await expect(page.locator("#global-verify-status")).toContainText(/verified/i);
  const completed = await Order.findById(ids.readyOtp).lean();
  expect(completed.status).toBe("completed");
  expect(completed.pickupMethod).toBe("otp");
  await shot(page, "04-otp-verification", "success");

  const replay = await page.request.post("/vendor/verify", {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    data: { otp: "666666" },
  });
  expect([404, 409]).toContain(replay.status());

  const pendingJson = await page.request.get("/vendor/orders/pending.json", {
    headers: { Accept: "application/json" },
  });
  const body = await pendingJson.text();
  expect(pendingJson.ok()).toBeTruthy();
  expect(body).not.toContain("pickupOtp");
  expect(body).not.toContain("666666");
});

// ---------------------------------------------------------------------------
// B3 — Shared QR scanner: collapse, denial, fake camera, replay, cleanup
// ---------------------------------------------------------------------------
test("B3 QR scanner is collapsed, handles denial and verifies through a mocked camera", async ({ browser }) => {
  // A valid token for shopA presented by shopB's vendor is refused before any
  // state change.
  const intruder = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await login(intruder, emails.vendorB);
  const wrongShop = await intruder.request.post("/vendor/verify-qr", {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    data: { qr: fixture.qr.camera },
  });
  expect(wrongShop.status()).toBe(404);
  expect(await orderStatus(ids.readyCamera)).toBe("ready_for_pickup");
  await intruder.close();

  // Camera denial produces a vendor-actionable alert and changes nothing.
  const denialContext = await browser.newContext();
  await denialContext.addInitScript(() => {
    window.BarcodeDetector = class {
      detect() {
        return Promise.resolve([]);
      }
    };
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new Error("Permission denied"));
  });
  const denial = await denialContext.newPage();
  await login(denial, emails.vendorA);
  await denial.goto("/vendor/orders/pending");
  await denial.locator("#pickup-verification summary").click();
  await expect(denial.locator("#global-qr-scan-btn")).toBeVisible();
  let dialogMessage = null;
  denial.once("dialog", async (dialog) => {
    dialogMessage = dialog.message();
    await dialog.accept();
  });
  await denial.locator("#global-qr-scan-btn").click();
  await expect.poll(() => dialogMessage).toContain("Camera unavailable");
  expect(await orderStatus(ids.readyCamera)).toBe("ready_for_pickup");
  await denialContext.close();

  // Valid scan through the real client path with a controlled camera.
  const context = await browser.newContext();
  await context.addInitScript((token) => {
    window.__qaTrackStops = 0;
    const originalStop = MediaStreamTrack.prototype.stop;
    MediaStreamTrack.prototype.stop = function stop() {
      window.__qaTrackStops += 1;
      return originalStop.call(this);
    };
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    window.BarcodeDetector = class {
      detect() {
        return Promise.resolve([{ rawValue: token }]);
      }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 4;
      canvas.height = 4;
      return canvas.captureStream(1);
    };
  }, fixture.qr.camera);
  const page = await context.newPage();
  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");
  await expect(page.locator("#pickup-verification")).not.toHaveAttribute("open", /.*/);
  await page.locator("#pickup-verification summary").click();
  await shot(page, "05-qr-scanner", "desktop-expanded");
  await page.locator("#global-qr-scan-btn").click();
  await expect(page.locator("#global-verify-status")).toContainText(/verified/i, {
    timeout: 20_000,
  });
  await shot(page, "05-qr-scanner", "success");
  const completed = await Order.findById(ids.readyCamera).lean();
  expect(completed.status).toBe("completed");
  expect(completed.pickupMethod).toBe("qr");
  await expect(page.locator("#global-qr-video")).toBeHidden();
  expect(await page.evaluate(() => window.__qaTrackStops)).toBeGreaterThan(0);

  // Invalid and replayed tokens fail closed.
  const invalid = await page.request.post("/vendor/verify-qr", {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    data: { qr: "v1.bad-token.shop.signature" },
  });
  expect(invalid.status()).toBe(400);
  const replay = await page.request.post("/vendor/verify-qr", {
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    data: { qr: fixture.qr.camera },
  });
  expect(replay.status()).toBe(409);
  expect((await Order.findById(ids.readyCamera).lean()).status).toBe("completed");
  await context.close();
});

// ---------------------------------------------------------------------------
// B4 — Manual completion and idempotency
// ---------------------------------------------------------------------------
test("B4 manual Complete Order closes once and leaves inventory untouched", async ({ page }) => {
  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");
  const ready = card(page, ids.readyManual);
  await expect(ready.locator('button:has-text("Complete Order")')).toBeVisible();
  const stockBefore = (await MenuItem.findById(ids.burger).lean()).inventoryStock;
  await ready.locator('button:has-text("Complete Order")').click();
  await expect(card(page, ids.readyManual)).toHaveCount(0);
  await expect(page.locator("#global-verify-status")).toContainText(/completed/i);

  const completed = await Order.findById(ids.readyManual).lean();
  expect(completed.status).toBe("completed");
  expect(completed.pickupMethod).toBe("manual");
  expect(completed.collectedAt).toBeTruthy();
  // The order was paid with stock already deducted; completion must neither
  // deduct again nor restore it, and the audit record stays intact.
  expect(completed.inventoryDeduction.status).toBe("deducted");
  expect((await MenuItem.findById(ids.burger).lean()).inventoryStock).toBe(stockBefore);

  const duplicate = await page.request.post(`/vendor/orders/${ids.readyManual}/complete`, {
    headers: { Accept: "application/json" },
  });
  expect(duplicate.status()).toBe(409);
  expect((await MenuItem.findById(ids.burger).lean()).inventoryStock).toBe(stockBefore);
  await shot(page, "10-regression", "manual-complete-pending");
});

// ---------------------------------------------------------------------------
// B5 — Order details page and no-JavaScript fallback
// ---------------------------------------------------------------------------
test("B5 details page completes on mobile and without JavaScript", async ({ browser, page }) => {
  await login(page, emails.vendorA);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/vendor/orders/${ids.readyDetails}`);
  const complete = page.locator('button:has-text("Complete Order")');
  await expect(complete).toBeVisible();
  await expect(page.locator("details.verify-disclosure")).not.toHaveAttribute("open", /.*/);
  await expect(page.locator('input[name="otp"]')).toBeHidden();
  await noOverflow(page);
  await shot(page, "06-order-details", "mobile-ready");

  await page.locator("details.verify-disclosure summary").click();
  await expect(page.locator('input[name="otp"]')).toBeVisible();
  await page.locator("details.verify-disclosure summary").click();
  await Promise.all([
    page.waitForURL(/\/vendor\/orders\/pending$/),
    complete.click(),
  ]);
  expect((await Order.findById(ids.readyDetails).lean()).pickupMethod).toBe("manual");

  const noJsContext = await browser.newContext({ javaScriptEnabled: false });
  const noJs = await noJsContext.newPage();
  await login(noJs, emails.vendorA);
  await noJs.goto(`/vendor/orders/${ids.readyNoJs}`);
  await Promise.all([
    noJs.waitForURL(/\/vendor\/orders\/pending$/),
    noJs.locator('button:has-text("Complete Order")').click(),
  ]);
  const noJsOrder = await Order.findById(ids.readyNoJs).lean();
  expect(noJsOrder.status).toBe("completed");
  expect(noJsOrder.pickupMethod).toBe("manual");
  await shot(noJs, "06-order-details", "nojs-pending");
  await noJsContext.close();
});

// ---------------------------------------------------------------------------
// B6 — Polling preserves open disclosures, typed OTP, focus and scanner
// ---------------------------------------------------------------------------
test("B6 polling preserves open verification, typed OTP, focus and scanner", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    window.BarcodeDetector = class {
      detect() {
        return Promise.resolve([]);
      }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 4;
      canvas.height = 4;
      return canvas.captureStream(1);
    };
  });
  const page = await context.newPage();
  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");

  const ready = card(page, ids.readyPoll);
  await ready.locator("details.verify-disclosure summary").click();
  const otp = ready.locator('input[name="otp"]');
  await otp.fill("12");
  await otp.focus();

  await page.locator("#pickup-verification summary").click();
  await page.locator("#global-qr-scan-btn").click();
  await expect(page.locator("#global-qr-video")).toBeVisible();
  // Re-focus the OTP after starting the camera, then let polling run.
  await otp.focus();

  // A server-side change triggers the 5-second pending poll.
  const created = await Order.create({
    customer: (await User.findOne({ email: emails.student }).lean())._id,
    shop: ids.shopA,
    items: [{ menuItem: ids.burger, name: "QA Burger", price: 120, quantity: 1, status: "active" }],
    total: 120,
    pickupOtp: "181818",
    status: "paid",
    paymentNote: "pay_qa_poll",
    transactionId: "pay_qa_poll",
    amountChargedPaise: 12000,
  });
  const createdId = String(created._id);
  // While the scanner is active the page intentionally defers list rendering
  // so polling cannot tear down the camera interaction. One poll cycle runs,
  // preserving the disclosure, typed value and focus.
  await page.waitForTimeout(6500);
  await expect(card(page, createdId)).toHaveCount(0);
  await expect(ready.locator("details.verify-disclosure")).toHaveAttribute("open", /.*/);
  await expect(otp).toHaveValue("12");
  expect(await otp.evaluate((element) => element === document.activeElement)).toBe(true);
  await expect(page.locator("#pickup-verification")).toHaveAttribute("open", /.*/);
  await expect(page.locator("#global-qr-video")).toBeVisible();

  // Closing the scanner stops the camera and flushes the deferred render; the
  // new order appears and the typed verification state survives.
  await page.locator("#pickup-verification summary").click();
  await expect(card(page, createdId), "deferred poll render applies after scanner close").toHaveCount(1);
  await expect(ready.locator("details.verify-disclosure")).toHaveAttribute("open", /.*/);
  await expect(otp).toHaveValue("12");
  await expect(page.locator("#global-qr-video")).toBeHidden();

  expect(await orderStatus(ids.readyPoll)).toBe("ready_for_pickup");
  await shot(page, "03-pending-orders", "polling-preserved");
  await context.close();
});

// ---------------------------------------------------------------------------
// Visual matrix — six viewports, key vendor/student screens
// ---------------------------------------------------------------------------
test("V1 six viewports have no horizontal overflow on key screens", async ({ browser }) => {
  test.setTimeout(180_000);
  const widths = [
    [320, 720],
    [375, 812],
    [390, 844],
    [768, 1024],
    [1280, 800],
    [1440, 900],
  ];
  const vendor = await browser.newPage();
  const student = await browser.newPage();
  await login(vendor, emails.vendorA);
  await login(student, emails.student, /\/$/);

  for (const [width, height] of widths) {
    await vendor.setViewportSize({ width, height });
    await vendor.goto("/vendor/orders/pending");
    await noOverflow(vendor);
    await shot(vendor, "09-mobile-layout", `vendor-pending-${width}`);

    await vendor.goto(`/vendor/orders/${ids.readyPoll}`);
    await expect(vendor.locator('button:has-text("Complete Order")')).toBeVisible();
    await noOverflow(vendor);
    await shot(vendor, "09-mobile-layout", `vendor-details-${width}`);

    await student.setViewportSize({ width, height });
    await student.goto("/shops");
    await noOverflow(student);
    await shot(student, "09-mobile-layout", `student-shops-${width}`);

    await student.goto(`/shops/${slugs.shopA}`);
    await noOverflow(student);
    await shot(student, "09-mobile-layout", `student-menu-${width}`);
  }
  await vendor.close();
  await student.close();
});

// ---------------------------------------------------------------------------
// C1 — Vendor effective availability states
// ---------------------------------------------------------------------------
async function statusOf(page) {
  const root = page.locator("[data-shop-status]").first();
  return {
    available: await root.getAttribute("data-shop-available"),
    manual: await root.getAttribute("data-shop-open"),
    action: (await root.locator("[data-shop-status-action]").innerText()).trim(),
    current: (await root.locator("[data-shop-status-current]").innerText()).trim(),
    disabled: await root.locator("[data-shop-status-toggle]").isDisabled(),
  };
}

test("C1 vendor status shows effective availability for every shop state", async ({ browser }) => {
  const cases = [
    { email: emails.vendorA, available: "true", action: "SHOP IS OPEN", disabled: false, current: /accepting orders/i },
    { email: emails.vendorB, available: "false", action: "SHOP IS CLOSED", disabled: false, current: /outside scheduled hours/i },
    { email: emails.vendorD, available: "true", action: "SHOP IS OPEN", disabled: false, current: /accepting orders/i },
    { email: emails.vendorE, available: "false", action: "SHOP IS CLOSED", disabled: true, current: /disabled by an admin/i },
    { email: emails.vendorL, available: "true", action: "SHOP IS OPEN", disabled: false, current: /accepting orders/i },
  ];
  for (const entry of cases) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await login(page, entry.email);
    await page.goto("/vendor/orders/pending");
    const status = await statusOf(page);
    expect(status.available, `${entry.email} effective`).toBe(entry.available);
    expect(status.action, `${entry.email} action`).toBe(entry.action);
    expect(status.current, `${entry.email} reason`).toMatch(entry.current);
    expect(status.disabled, `${entry.email} disabled`).toBe(entry.disabled);
    await shot(page, "07-vendor-availability", entry.email.split(".")[2].split("@")[0]);
    await page.close();
  }
});

// ---------------------------------------------------------------------------
// C2 — Scheduled closing reaches open vendor/student pages, without writes
// ---------------------------------------------------------------------------
function istHHMM(date) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return `${String(ist.getUTCHours()).padStart(2, "0")}:${String(ist.getUTCMinutes()).padStart(2, "0")}`;
}

test("C2 scheduled closing updates vendor and student pages and keeps isOpen", async ({ browser }) => {
  test.setTimeout(210_000);
  const boundary = new Date(Date.now() + 2 * 60 * 1000);
  boundary.setSeconds(0, 0);
  await Shop.updateOne(
    { _id: ids.shopS },
    { $set: { openingTime: "00:00", closingTime: istHHMM(boundary), isOpen: true } },
  );
  const waitMs = boundary.getTime() - Date.now() + 45_000;
  const beforeSync = await Shop.findById(ids.shopS).lean();

  const vendor = await browser.newPage();
  const listing = await browser.newPage();
  const menu = await browser.newPage();
  await login(vendor, emails.vendorS);
  await login(listing, emails.student, /\/$/);
  await login(menu, emails.student, /\/$/);
  await vendor.goto("/vendor/orders/pending");
  await listing.goto("/shops");
  await menu.goto(`/shops/${slugs.shopS}`);

  await expect(vendor.locator("[data-shop-status]")).toHaveAttribute("data-shop-available", "true");
  await expect(listing.locator(`[data-shop-id="${ids.shopS}"]`)).toHaveAttribute("data-shop-available", "true");
  await expect(menu.locator("[data-shop-availability]").first()).toHaveAttribute("data-shop-available", "true");

  await expect
    .poll(async () => statusOf(vendor), { timeout: waitMs, intervals: [1000] })
    .toMatchObject({ available: "false", action: "SHOP IS CLOSED" });
  await expect(listing.locator(`[data-shop-id="${ids.shopS}"]`)).toHaveAttribute("data-shop-available", "false");
  await expect(menu.locator("[data-shop-availability]").first()).toHaveAttribute("data-shop-available", "false");
  await expect(listing.locator(`[data-shop-id="${ids.shopS}"] [data-shop-availability-label]`)).toHaveText("Closed");

  const persisted = await Shop.findById(ids.shopS).lean();
  expect(persisted.isOpen).toBe(true);
  expect(persisted.closingTime).toBe(istHHMM(boundary));
  // The derived sync must not touch the document at all.
  expect(persisted.updatedAt.getTime()).toBe(beforeSync.updatedAt.getTime());

  await shot(vendor, "07-vendor-availability", "scheduled-closed-vendor");
  await shot(listing, "08-student-availability", "scheduled-closed-listing");
  await shot(menu, "08-student-availability", "scheduled-closed-menu");
  await vendor.close();
  await listing.close();
  await menu.close();
});

// ---------------------------------------------------------------------------
// C3 — Manual availability during and outside hours
// ---------------------------------------------------------------------------
test("C3 manual toggle changes the stored preference without bypassing hours", async ({ browser, page }) => {
  await login(page, emails.vendorA);
  await page.goto("/vendor/orders/pending");
  const toggle = page.locator("[data-shop-status-toggle]");
  const root = page.locator("[data-shop-status]");
  await expect(root).toHaveAttribute("data-shop-available", "true");

  await toggle.click();
  await expect(root).toHaveAttribute("data-shop-available", "false");
  await expect(root.locator("[data-shop-status-action]")).toHaveText("SHOP IS CLOSED");
  expect((await Shop.findById(ids.shopA).lean()).isOpen).toBe(false);

  await toggle.click();
  await expect(root).toHaveAttribute("data-shop-available", "true");
  expect((await Shop.findById(ids.shopA).lean()).isOpen).toBe(true);
  await shot(page, "07-vendor-availability", "manual-reopened");

  // Outside hours: turning the manual preference on must not make it open.
  const outside = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await login(outside, emails.vendorF);
  await outside.goto("/vendor/orders/pending");
  const outsideRoot = outside.locator("[data-shop-status]");
  await expect(outsideRoot).toHaveAttribute("data-shop-available", "false");
  await outsideRoot.locator("[data-shop-status-toggle]").click();
  await expect
    .poll(async () => (await Shop.findById(ids.shopF).lean()).isOpen)
    .toBe(true);
  await expect(outsideRoot).toHaveAttribute("data-shop-available", "false");
  await expect(outsideRoot.locator("[data-shop-status-action]")).toHaveText("SHOP IS CLOSED");
  await expect(outsideRoot.locator("[data-shop-status-current]")).toContainText("Outside scheduled hours");
  await shot(outside, "07-vendor-availability", "outside-hours-manual-on");
  await outside.close();
});

// ---------------------------------------------------------------------------
// C4 — Student restrictions while effectively closed
// ---------------------------------------------------------------------------
test("C4 closed shops block new orders but do not stop existing fulfilment", async ({ browser, page }) => {
  await login(page, emails.student, /\/$/);

  await page.goto(`/shops/${slugs.shopB}`);
  await expect(page.locator("[data-shop-availability-label]").first()).toHaveText("Closed");
  await expect(page.locator(`[data-availability-action] form`)).toHaveCount(0);
  await noOverflow(page);
  await shot(page, "08-student-availability", "closed-menu");

  // Inactive shops disappear from the student listing and direct URLs bounce.
  await page.goto("/shops");
  await expect(page.locator(`[data-shop-id="${ids.shopE}"]`)).toHaveCount(0);
  await page.goto(`/shops/${slugs.shopE}`);
  await page.waitForURL(/\/shops$/);
  await expect(page.locator(`[data-shop-id="${ids.shopE}"]`)).toHaveCount(0);

  // Add-to-cart is rejected server-side.
  const add = await page.request.post("/cart/add", {
    form: {
      menuItemId: ids.closedItem,
      quantity: "1",
      redirect: `/shops/${slugs.shopB}`,
    },
    maxRedirects: 0,
  });
  expect([302, 303]).toContain(add.status());
  await page.goto("/cart");
  await expect(page.locator("body")).toContainText(/currently closed/i);

  // Direct order initiation is rejected before any gateway work.
  await page.goto(`/shops/${slugs.shopA}`);
  await page.request.post("/cart/add", {
    form: { menuItemId: ids.burger, quantity: "1", redirect: `/shops/${slugs.shopA}` },
  });
  await Shop.updateOne({ _id: ids.shopA }, { $set: { isOpen: false } });
  const initiation = await page.request.post("/create-razorpay-order", {
    headers: { Accept: "application/json" },
    form: { pickupTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(), orderType: "dinein" },
  });
  expect(initiation.status()).toBe(400);
  expect(await initiation.json()).toMatchObject({ error: /currently closed/i });
  await Shop.updateOne({ _id: ids.shopA }, { $set: { isOpen: true } });

  // A paid/accepted order in the closed shop is still completable.
  const vendor = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await login(vendor, emails.vendorB);
  await vendor.goto("/vendor/orders/pending");
  await expect(vendor.locator("[data-shop-status]")).toHaveAttribute("data-shop-available", "false");
  await card(vendor, ids.readyClosedShop).locator('button:has-text("Complete Order")').click();
  await expect(card(vendor, ids.readyClosedShop)).toHaveCount(0);
  const completed = await Order.findById(ids.readyClosedShop).lean();
  expect(completed.status).toBe("completed");
  expect(completed.pickupMethod).toBe("manual");
  await vendor.close();
});

// ---------------------------------------------------------------------------
// C5 — Socket.IO propagation, public room isolation and reconnect snapshot
// ---------------------------------------------------------------------------
test("C5 vendor changes reach students, public rooms leak no vendor data, reconnect resyncs", async ({ browser }) => {
  const student = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await login(student, emails.student, /\/$/);
  await student.goto("/shops");
  await student.waitForFunction(() => window.__shopAvailabilitySocket && window.__shopAvailabilitySocket.connected);
  await student.evaluate(() => {
    window.__qaEvents = [];
    const socket = window.__shopAvailabilitySocket;
    for (const event of ["shop-availability", "shop-status", "pending-count"]) {
      socket.on(event, (payload) => window.__qaEvents.push({ event, payload }));
    }
  });

  const vendor = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await login(vendor, emails.vendorA);
  await vendor.goto("/vendor/orders/pending");
  await vendor.locator("[data-shop-status-toggle]").click();
  await expect(student.locator(`[data-shop-id="${ids.shopA}"]`)).toHaveAttribute("data-shop-available", "false");
  await expect(student.locator(`[data-shop-id="${ids.shopA}"] [data-shop-availability-label]`)).toHaveText("Closed");
  await shot(student, "08-student-availability", "live-manual-close");

  const availabilityEvents = await student.evaluate(() =>
    window.__qaEvents.filter((entry) => entry.event === "shop-availability"),
  );
  expect(availabilityEvents.length).toBeGreaterThan(0);
  const payload = availabilityEvents.at(-1).payload;
  expect(typeof payload.updatedAt).toBe("string");
  expect(typeof payload.evaluatedAt).toBe("string");

  // Vendor-only events must never reach the public student socket.
  const paid = await Order.create({
    customer: (await User.findOne({ email: emails.student }).lean())._id,
    shop: ids.shopA,
    items: [{ menuItem: ids.burger, name: "QA Burger", price: 120, quantity: 1, status: "active" }],
    total: 120,
    pickupOtp: "191919",
    status: "paid",
    paymentNote: "pay_qa_room",
    transactionId: "pay_qa_room",
    amountChargedPaise: 12000,
  });
  await vendor.reload({ waitUntil: "domcontentloaded" });
  await Promise.all([
    vendor.waitForNavigation({ waitUntil: "domcontentloaded" }),
    card(vendor, String(paid._id)).locator('button:has-text("Accept Order")').click(),
  ]);
  await vendor.waitForTimeout(1500);
  const leaked = await student.evaluate(() =>
    window.__qaEvents.filter((entry) => ["pending-count", "shop-status"].includes(entry.event)),
  );
  expect(leaked, "public student socket must not receive vendor-room events").toEqual([]);

  // Reconnect receives a current snapshot from the public room.
  await student.evaluate(() => window.__shopAvailabilitySocket.disconnect());
  await vendor.locator("[data-shop-status-toggle]").click();
  await expect
    .poll(async () => (await Shop.findById(ids.shopA).lean()).isOpen)
    .toBe(true);
  await student.evaluate(() => {
    window.__qaEvents = [];
    window.__shopAvailabilitySocket.connect();
  });
  await expect
    .poll(async () => student.evaluate(() => window.__qaEvents.filter((e) => e.event === "shop-availability").length))
    .toBeGreaterThan(0);
  // The listing joins every visible shop room, so isolate shopA's snapshot.
  const snapshot = await student.evaluate(
    (shopId) =>
      window.__qaEvents
        .filter((e) => e.event === "shop-availability" && e.payload.shopId === shopId)
        .at(-1)?.payload,
    ids.shopA,
  );
  expect(snapshot.available).toBe(true);
  expect(snapshot.shopId).toBe(ids.shopA);
  await vendor.close();
  await student.close();
});

// ---------------------------------------------------------------------------
// C6 — Live menu deletion, admin reset, shop deletion and reconnect snapshot
// ---------------------------------------------------------------------------
test("C6 menu deletion, reset and shop deletion update open student menus", async ({ browser }) => {
  const admin = await browser.newPage();
  await login(admin, emails.admin, /\/$/);
  await admin.goto("/admin");

  const student = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await login(student, emails.student, /\/$/);

  // Individual item deletion.
  const vendorH = await browser.newPage();
  await login(vendorH, emails.vendorH);
  await student.goto(`/shops/${slugs.shopH}`);
  await expect(student.locator(`tr[data-item-id="${ids.deleteItem}"]`)).toHaveCount(1);
  await shot(student, "08-student-availability", "menu-before-delete");
  const deleted = await vendorH.request.delete(`/vendor/menu/${ids.deleteItem}`);
  expect(deleted.ok()).toBeTruthy();
  await expect(student.locator(`tr[data-item-id="${ids.deleteItem}"]`)).toHaveCount(0);
  await expect(student.locator(`tr[data-item-id="${ids.deleteItemKeep}"]`)).toHaveCount(1);
  expect(await MenuItem.findById(ids.deleteItem).lean()).toBeNull();
  await shot(student, "08-student-availability", "menu-after-delete");

  // Admin menu reset removes every row from an open menu.
  await student.goto(`/shops/${slugs.shopA}`);
  await expect(student.locator("tr[data-item-id]").first()).toBeVisible();
  const reset = await admin.request.post(`/admin/vendors/${ids.vendorA}/menu/reset`, {
    headers: { Accept: "text/html" },
    form: { confirmation: "RESET" },
    maxRedirects: 0,
  });
  expect([302, 303]).toContain(reset.status());
  await expect(student.locator("tr[data-item-id]")).toHaveCount(0);
  expect(await MenuItem.countDocuments({ shop: ids.shopA })).toBe(0);
  await shot(student, "08-student-availability", "menu-after-admin-reset");

  // Shop deletion clears the open menu (one survivor row remains) and tombstones
  // the shop for connected students.
  await student.goto(`/shops/${slugs.shopH}`);
  await expect(student.locator(`tr[data-item-id="${ids.deleteItemKeep}"]`)).toHaveCount(1);
  await student.waitForFunction(() => window.__shopAvailabilitySocket && window.__shopAvailabilitySocket.connected);
  await student.evaluate(() => {
    window.__qaTombstone = null;
    window.__shopAvailabilitySocket.on("shop-availability", (payload) => {
      if (payload.deleted) window.__qaTombstone = payload;
    });
  });
  const deletion = await admin.request.post(`/admin/shops/${ids.shopH}/delete`, {
    form: {},
    maxRedirects: 0,
  });
  expect([302, 303]).toContain(deletion.status());
  await expect(student.locator("[data-shop-availability]").first()).toHaveAttribute("data-shop-available", "false");
  await expect.poll(() => student.evaluate(() => window.__qaTombstone)).not.toBeNull();
  const tombstone = await student.evaluate(() => window.__qaTombstone);
  expect(tombstone).toMatchObject({ shopId: ids.shopH, deleted: true, available: false });
  await expect(student.locator("tr[data-item-id]")).toHaveCount(0);
  expect(await Shop.findById(ids.shopH).lean()).toBeNull();
  await student.goto("/shops");
  await expect(student.locator(`[data-shop-id="${ids.shopH}"]`)).toHaveCount(0);
  // Unrelated shops and menus are untouched.
  await expect(student.locator(`[data-shop-id="${ids.shopD}"]`)).toHaveCount(1);
  expect(await MenuItem.findById(ids.noHoursItem).lean()).not.toBeNull();
  await shot(student, "08-student-availability", "listing-after-shop-delete");

  await vendorH.close();
  await admin.close();
  await student.close();
});

// ---------------------------------------------------------------------------
// Cross-system regression evidence
// ---------------------------------------------------------------------------
test("R1 regression evidence: scheduler/notifications, invoice path, roles, lifecycle", async ({ page }) => {
  await login(page, emails.vendorA);

  // The real scheduler and notification dispatch path ran, with external
  // delivery safely disabled (no tokens / no provider).
  const log = fs.readFileSync(fixture.serverLog, "utf8");
  expect(log).toMatch(/\[orders\] automatic ready sweep: .*"ready":1/);
  // Exactly one dispatch attempt for the boot catch-up and one for A3's
  // transition; the second sweep must not re-notify.
  const dispatches = log.match(/\[FCM\] order-ready dispatch skipped/g) || [];
  expect(dispatches).toHaveLength(2);
  expect(log).not.toMatch(/\[payment\] .*captured/i);

  // The invoice route must not 5xx. Issuance itself is blocked here because no
  // billing template is configured; the isolated billing suite covers issuance.
  const invoice = await page.request.get(`/vendor/orders/${ids.eligibleDue}/invoice?download=1`);
  expect([200, 404]).toContain(invoice.status());

  // Every pickup path executed by the suite persisted its method.
  const methods = (await Order.distinct("pickupMethod")).filter(Boolean).sort();
  expect(methods).toEqual(["manual", "otp", "qr"]);
  expect((await Order.findById(ids.eligibleDue).lean()).status).toBe("ready_for_pickup");

  // Ownership guard on the vendor surface.
  const student = await page.context().browser().newPage();
  await login(student, emails.student, /\/$/);
  const denied = await student.request.get("/vendor/orders/pending", { maxRedirects: 0 });
  expect([302, 303]).toContain(denied.status());
  // A signed-in student is bounced to their own surface, never the vendor page.
  expect(denied.headers().location).toBe("/");
  await student.close();
});
