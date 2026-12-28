import "./helpers/notification-modal-test-setup.js";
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

async function newPage(viewport = { width: 1024, height: 900 }, contextOptions = {}) {
  const context = await browser.newContext({ viewport, ...contextOptions });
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
      linkUrl: "https://maps.google.com/?q=campus",
      sortOrder: 2,
    }),
  );
});

test("browser: promo carousel renders responsive image-only banners, dots, click tracking and no overflow", async () => {
  const { context, page } = await newPage();
  try {
    await loginAsStudent(page);

    const slides = page.locator(".promo-slide");
    assert.equal(await slides.count(), 2);

    const data = await page.evaluate(() => {
      const heading = document.querySelector('section[aria-label="Partnered with"] .express-title');
      const headingWrap = heading ? heading.closest(".section-head") : null;
      const browse = document.querySelector(".home-hero > .btn-orange-grad");
      const carousel = document.querySelector("[data-promo-carousel]");
      const pickStyle = (el) => {
        if (!el) return null;
        const style = getComputedStyle(el);
        return {
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          color: style.color,
          marginTop: style.marginTop,
          marginBottom: style.marginBottom,
        };
      };
      const headingRect = heading ? heading.getBoundingClientRect() : null;
      const browseRect = browse ? browse.getBoundingClientRect() : null;
      const carouselRect = carousel ? carousel.getBoundingClientRect() : null;
      return {
        headingText: heading ? heading.textContent.trim() : null,
        headingStyle: pickStyle(heading),
        headingWrapStyle: pickStyle(headingWrap),
        headingLeft: headingRect ? headingRect.left : null,
        browseLeft: browseRect ? browseRect.left : null,
        headingToCarousel: headingRect && carouselRect ? carouselRect.top - headingRect.bottom : null,
        slides: Array.from(document.querySelectorAll(".promo-slide")).map((slide) => {
          const img = slide.querySelector(".promo-slide__img");
          const slideRect = slide.getBoundingClientRect();
          const imgRect = img ? img.getBoundingClientRect() : null;
          return {
            alt: img ? img.getAttribute("alt") : null,
            imgWidth: img ? img.getAttribute("width") : null,
            imgHeight: img ? img.getAttribute("height") : null,
            hasBody: Boolean(slide.querySelector(".promo-slide__body")),
            hasTitle: Boolean(slide.querySelector(".promo-slide__title")),
            hasSub: Boolean(slide.querySelector(".promo-slide__sub")),
            hasCta: Boolean(slide.querySelector(".promo-slide__cta")),
            text: slide.textContent.trim(),
            imgFit: img ? getComputedStyle(img).objectFit : null,
            imgFills: imgRect
              ? imgRect.width >= slideRect.width - 2 && imgRect.height >= slideRect.height - 2
              : false,
            href: slide.getAttribute("href"),
            target: slide.getAttribute("target"),
            rel: slide.getAttribute("rel"),
          };
        }),
      };
    });

    assert.equal(data.headingText, "Partnered with");
    assert.equal(data.headingStyle.fontSize, "18px");
    assert.equal(data.headingStyle.fontWeight, "800");
    assert.equal(data.headingStyle.color, "rgb(17, 24, 39)");
    assert.equal(data.headingWrapStyle.marginTop, "20px");
    assert.equal(data.headingWrapStyle.marginBottom, "10px");
    assert.ok(
      Math.abs(data.headingLeft - data.browseLeft) <= 1,
      `heading left ${data.headingLeft} does not align with browse button ${data.browseLeft}`,
    );
    assert.ok(
      data.headingToCarousel >= 8 && data.headingToCarousel <= 12,
      `heading-to-carousel gap ${data.headingToCarousel}px outside expected spacing`,
    );
    assert.deepEqual(
      data.slides.map((slide) => slide.alt),
      ["Neha Restaurant Specials", "Weekend Combo Deal"],
    );
    for (const slide of data.slides) {
      assert.equal(slide.imgWidth, "1200");
      assert.equal(slide.imgHeight, "400");
      assert.equal(slide.hasBody, false);
      assert.equal(slide.hasTitle, false);
      assert.equal(slide.hasSub, false);
      assert.equal(slide.hasCta, false);
      assert.equal(slide.text, "");
      assert.equal(slide.imgFit, "cover");
      assert.equal(slide.imgFills, true);
      assert.match(slide.href, /^\/promotions\/[a-f0-9]+\/click$/);
    }
    assert.equal(data.slides[0].target, null);
    assert.equal(data.slides[1].target, "_blank");
    assert.equal(data.slides[1].rel, "noopener");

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

    for (const width of [320, 375, 393]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(80);
      const layout = await page.evaluate(() => {
        const slide = document.querySelector(".promo-slide");
        const rect = slide.getBoundingClientRect();
        const img = slide.querySelector(".promo-slide__img");
        return {
          slideWidth: rect.width,
          slideHeight: rect.height,
          radius: getComputedStyle(slide).borderRadius,
          imgFit: getComputedStyle(img).objectFit,
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      assert.ok(
        Math.abs(layout.slideHeight / layout.slideWidth - 1 / 3) <= 0.02,
        `mobile slide aspect ${layout.slideWidth}x${layout.slideHeight} at ${width}px is not 3:1`,
      );
      assert.equal(layout.radius, "16px");
      assert.equal(layout.imgFit, "cover");
      assert.equal(layout.scrollWidth, layout.clientWidth, `${width}px horizontal overflow`);
    }

    for (const width of [768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(80);
      const layout = await page.evaluate(() => {
        const carousel = document.querySelector(".promo-carousel").getBoundingClientRect();
        const slide = document.querySelector(".promo-slide");
        const slideRect = slide.getBoundingClientRect();
        const img = slide.querySelector(".promo-slide__img");
        return {
          carouselWidth: carousel.width,
          carouselCenter: carousel.left + carousel.width / 2,
          viewportWidth: window.innerWidth,
          slideWidth: slideRect.width,
          slideHeight: slideRect.height,
          radius: getComputedStyle(slide).borderRadius,
          imgFit: getComputedStyle(img).objectFit,
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      assert.ok(layout.carouselWidth <= 900.5, `desktop carousel width ${layout.carouselWidth} at ${width}px exceeds 900px`);
      assert.ok(
        Math.abs(layout.carouselCenter - layout.viewportWidth / 2) <= 2,
        `desktop carousel at ${width}px is not centered`,
      );
      assert.ok(layout.slideHeight <= 300.5, `desktop slide height ${layout.slideHeight} at ${width}px exceeds 300px`);
      assert.ok(
        Math.abs(layout.slideHeight / layout.slideWidth - 1 / 3) <= 0.02,
        `desktop slide aspect ${layout.slideWidth}x${layout.slideHeight} at ${width}px is not 3:1`,
      );
      assert.equal(layout.radius, "16px");
      assert.equal(layout.imgFit, "cover");
      assert.equal(layout.scrollWidth, layout.clientWidth, `${width}px horizontal overflow`);
    }

    await assertNoOverflow(page, [320, 375, 393, 768, 1024, 1280, 1440], "student home promo carousel");

    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => {
      document.querySelector("[data-promo-track]").scrollLeft = 0;
    });
    await page.waitForTimeout(80);
    const mobile = await page.evaluate(() => {
      const browse = document.querySelector(".home-hero > .btn-orange-grad").getBoundingClientRect();
      const slide = document.querySelector(".promo-slide");
      const slideRect = slide.getBoundingClientRect();
      return {
        browseLeft: browse.left,
        browseRight: browse.right,
        browseWidth: browse.width,
        slideLeft: slideRect.left,
        slideRight: slideRect.right,
        slideWidth: slideRect.width,
        slideHeight: slideRect.height,
        radius: getComputedStyle(slide).borderRadius,
      };
    });
    assert.ok(Math.abs(mobile.slideWidth - mobile.browseWidth) <= 1, "banner width does not match Browse Canteens button");
    assert.ok(
      Math.abs(mobile.slideLeft - mobile.browseLeft) <= 1,
      `banner left ${mobile.slideLeft} does not match Browse Canteens left ${mobile.browseLeft}`,
    );
    assert.ok(
      Math.abs(mobile.slideRight - mobile.browseRight) <= 1,
      `banner right ${mobile.slideRight} does not match Browse Canteens right ${mobile.browseRight}`,
    );
    assert.ok(
      Math.abs(mobile.slideHeight - mobile.slideWidth / 3) <= 2,
      `banner height ${mobile.slideHeight} is not ~width/3 (${mobile.slideWidth / 3})`,
    );
    assert.equal(mobile.radius, "16px");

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

    // External slide opens a new tab (target/rel) and still records the click.
    await page.goto(`${baseUrl}/`, { waitUntil: "load" });
    await page.locator("[data-promo-carousel]").waitFor({ state: "visible" });
    const secondSlide = slides.nth(1);
    await secondSlide.scrollIntoViewIfNeeded();
    const popupPromise = context.waitForEvent("page");
    await secondSlide.click();
    const popup = await popupPromise;
    let secondUpdated;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      secondUpdated = await Promotion.findOne({ title: "Weekend Combo Deal" }).lean();
      if (secondUpdated.clicks >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(secondUpdated.clicks, 1);
    assert.ok(
      seenClickPaths.includes(`/promotions/${secondUpdated._id}/click`),
      `expected external click request to /promotions/${secondUpdated._id}/click, saw ${JSON.stringify(seenClickPaths)}`,
    );
    await popup.close();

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

test("browser: promo carousel hides dots for a single promotion and keeps banner click tracking", async () => {
  await Promotion.deleteMany({ title: "Weekend Combo Deal" });
  const { context, page } = await newPage({ width: 393, height: 852 });
  try {
    await loginAsStudent(page);
    assert.equal(await page.locator(".promo-slide").count(), 1);
    assert.equal(await page.locator(".promo-carousel__dots").count(), 0);
    assert.equal(await page.locator(".promo-carousel__dot").count(), 0);

    const seenClickPaths = [];
    await context.route("**/promotions/*/click", async (route) => {
      seenClickPaths.push(new URL(route.request().url()).pathname);
      await route.continue();
    });
    await page.locator(".promo-slide").click();
    await page.waitForURL((url) => url.pathname === "/shops", { timeout: 15000 });
    assert.ok(
      seenClickPaths.includes(`/promotions/${firstPromo._id}/click`),
      `expected click request to /promotions/${firstPromo._id}/click, saw ${JSON.stringify(seenClickPaths)}`,
    );
    const updated = await Promotion.findById(firstPromo._id).lean();
    assert.equal(updated.clicks, 1);
  } finally {
    await context.close();
  }
});

test("browser: promo carousel respects reduced motion (no auto-rotate)", async () => {
  const { context, page } = await newPage({ width: 393, height: 844 }, { reducedMotion: "reduce" });
  try {
    await loginAsStudent(page);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(5600);
    const activeIndex = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-promo-dot]")).findIndex((dot) =>
        dot.classList.contains("is-active"),
      ),
    );
    assert.equal(activeIndex, 0);
  } finally {
    await context.close();
  }
});
