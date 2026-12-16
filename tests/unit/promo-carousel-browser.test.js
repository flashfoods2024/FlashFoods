import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";
import { Promotion } from "../../models/Promotion.js";
import { User } from "../../models/User.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, "..", "..");
const DB_NAME = "promo-carousel-browser";
const STUDENT_EMAIL = "promo.student@flashfoods.test";
const STUDENT_PASSWORD = "promopass";

let mongo;
let serverProcess;
let serverPort;
let baseUrl;
let browser;
let serverLog = "";
let student;
let firstPromo;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, child) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 25000) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early (${child.exitCode})\n${serverLog}`);
    }
    try {
      const response = await fetch(`${url}/login`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Server did not start within 25s\n${serverLog}`);
}

function promotionData(overrides = {}) {
  const now = Date.now();
  return {
    title: "Neha Restaurant Specials",
    subtitle: "Fresh Food & Drinks!",
    imageUrl: "/icon.png",
    imagePublicId: "",
    linkUrl: "/shops",
    ctaLabel: "Order Now",
    sortOrder: 1,
    isActive: true,
    startsAt: new Date(now - 3600_000),
    endsAt: new Date(now + 3600_000),
    ...overrides,
  };
}

async function newPage(viewport = { width: 1024, height: 900 }) {
  const context = await browser.newContext({ viewport });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  return { context, page };
}

async function loginAsStudent(page) {
  await page.goto(`${baseUrl}/login`, { waitUntil: "load" });
  await page.locator('input[name="email"]').fill(STUDENT_EMAIL);
  await page.locator('input[name="password"]').fill(STUDENT_PASSWORD);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/", { timeout: 15000 }),
    page.locator('button[type="submit"]').click(),
  ]);
  await page.locator("[data-promo-carousel]").waitFor({ state: "visible" });
}

async function assertNoOverflow(page, widths, label) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.equal(
      dimensions.scrollWidth <= dimensions.clientWidth,
      true,
      `${label} overflows at ${width}px: ${JSON.stringify(dimensions)}`,
    );
  }
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri(DB_NAME);
  await mongoose.connect(uri);

  serverPort = await getFreePort();
  serverProcess = spawn(process.execPath, ["server.js"], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(serverPort),
      MONGODB_URI: uri,
      MONGO_URI: "",
      SESSION_SECRET: "promo-browser-test-secret",
      ASSET_VERSION: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProcess.stdout.on("data", (chunk) => {
    serverLog += chunk.toString();
  });
  serverProcess.stderr.on("data", (chunk) => {
    serverLog += chunk.toString();
  });
  baseUrl = `http://127.0.0.1:${serverPort}`;
  await waitForServer(baseUrl, serverProcess);
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        serverProcess.kill("SIGKILL");
        resolve();
      }, 3000);
      serverProcess.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Promotion.deleteMany({}), User.deleteMany({})]);
  student = await User.create({
    name: "Promo Student",
    email: STUDENT_EMAIL,
    phone: "9000000099",
    role: "student",
    passwordHash: await bcrypt.hash(STUDENT_PASSWORD, 4),
  });
  firstPromo = await Promotion.create(
    promotionData({
      title: "Neha Restaurant Specials",
      subtitle: "Fresh Food & Drinks!",
      linkUrl: "/shops",
      sortOrder: 1,
    }),
  );
  await Promotion.create(
    promotionData({
      title: "Weekend Combo Deal",
      subtitle: "Save on every meal",
      linkUrl: "/shops?sort=price",
      sortOrder: 2,
    }),
  );
});

test("browser: promo carousel renders split cards, dots, click tracking and no mobile overflow", async () => {
  const { context, page } = await newPage();
  try {
    await loginAsStudent(page);

    const slides = page.locator(".promo-slide");
    assert.equal(await slides.count(), 2);

    const info = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".promo-slide")).map((slide) => {
        const body = slide.querySelector(".promo-slide__body");
        const media = slide.querySelector(".promo-slide__media");
        const img = slide.querySelector(".promo-slide__img");
        const cta = slide.querySelector(".promo-slide__cta");
        const title = slide.querySelector(".promo-slide__title");
        const bodyRect = body.getBoundingClientRect();
        const mediaRect = media.getBoundingClientRect();
        const ctaStyle = getComputedStyle(cta);
        return {
          title: title.textContent.trim(),
          hasBody: Boolean(body),
          hasMedia: Boolean(media),
          hasImg: Boolean(img),
          bodyRight: bodyRect.right,
          bodyWidth: bodyRect.width,
          mediaLeft: mediaRect.left,
          mediaWidth: mediaRect.width,
          ctaText: cta.textContent.trim(),
          ctaBorderRadius: ctaStyle.borderRadius,
          ctaBackground: ctaStyle.backgroundImage,
          ctaColor: ctaStyle.color,
        };
      }),
    );

    assert.deepEqual(
      info.map((slide) => slide.title),
      ["Neha Restaurant Specials", "Weekend Combo Deal"],
    );
    for (const slide of info) {
      assert.equal(slide.hasBody, true);
      assert.equal(slide.hasMedia, true);
      assert.equal(slide.hasImg, true);
      assert.ok(slide.bodyRight <= slide.mediaLeft + 1, "text panel must be left of image panel");
      assert.ok(slide.bodyWidth > slide.mediaWidth, "text panel should be the wider half");
      assert.match(slide.ctaText, /Order Now/i);
      assert.match(slide.ctaBackground, /linear-gradient/);
      assert.equal(slide.ctaColor, "rgb(255, 255, 255)");
      assert.ok(parseFloat(slide.ctaBorderRadius) >= 100, "CTA must be a rounded pill");
    }

    assert.equal(await page.locator(".promo-carousel__dot").count(), 2);
    assert.equal(
      await page.locator('[data-promo-dot="0"]').evaluate((el) => el.classList.contains("is-active")),
      true,
    );
    assert.equal(
      await page.locator('[data-promo-dot="1"]').evaluate((el) => el.classList.contains("is-active")),
      false,
    );

    await page.locator('[data-promo-dot="1"]').click();
    await page.waitForFunction(() => {
      const dots = Array.from(document.querySelectorAll("[data-promo-dot]"));
      return dots[1] && dots[1].classList.contains("is-active") && !dots[0].classList.contains("is-active");
    });
    await page.waitForFunction(
      () => document.querySelector("[data-promo-track]").scrollLeft > 0,
    );

    await assertNoOverflow(page, [320, 375, 390, 768], "student home promo carousel");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);
    const stacked = await page.evaluate(() => {
      const slide = document.querySelector(".promo-slide");
      const body = slide.querySelector(".promo-slide__body").getBoundingClientRect();
      const media = slide.querySelector(".promo-slide__media").getBoundingClientRect();
      return { bodyBottom: body.bottom, mediaTop: media.top };
    });
    assert.ok(stacked.bodyBottom <= stacked.mediaTop + 1, "narrow mobile stacks text above image");

    const firstSlide = slides.first();
    await firstSlide.scrollIntoViewIfNeeded();
    const seenClickPaths = [];
    await context.route("**/promotions/*/click", async (route) => {
      seenClickPaths.push(new URL(route.request().url()).pathname);
      await route.continue();
    });
    await firstSlide.click();
    await page.waitForURL((url) => url.pathname === "/shops", { timeout: 15000 });
    assert.ok(
      seenClickPaths.includes(`/promotions/${firstPromo._id}/click`),
      `expected click request to /promotions/${firstPromo._id}/click, saw ${JSON.stringify(seenClickPaths)}`,
    );
    const updated = await Promotion.findById(firstPromo._id).lean();
    assert.equal(updated.clicks, 1);

    // Auto-rotate advances after 5s when no interaction pauses the carousel.
    await page.goto(`${baseUrl}/`, { waitUntil: "load" });
    await page.locator("[data-promo-carousel]").waitFor({ state: "visible" });
    await page.mouse.move(5, 5);
    await page.waitForFunction(
      () => {
        const dots = Array.from(document.querySelectorAll("[data-promo-dot]"));
        return dots[1] && dots[1].classList.contains("is-active");
      },
      null,
      { timeout: 9000 },
    );
  } finally {
    await context.close();
  }
});
