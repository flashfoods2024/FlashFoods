// Build-only verification for the student bottom navigation.
import { MongoMemoryServer } from "mongodb-memory-server-core";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "Build", "screens");
fs.mkdirSync(OUT, { recursive: true });

const mongo = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongo.getUri();
process.env.PORT = "4322";
process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "nav-ui-test";
await import("../server.js");

const { Shop } = await import("../models/Shop.js");
const { MenuItem } = await import("../models/MenuItem.js");
const { User } = await import("../models/User.js");
for (let i = 0; i < 60 && mongoose.connection.readyState !== 1; i += 1) {
  await new Promise((r) => setTimeout(r, 250));
}

const shop = await Shop.create({ name: "Nav Canteen", slug: "nav-canteen", isOpen: true, isActive: true });
await MenuItem.create({
  shop: shop._id,
  name: "Test Meal",
  category: "Meals",
  price: 99,
  image: "/food-placeholder.svg",
  available: true,
  manualAvailable: true,
  variants: [{ label: "Regular", price: 99 }],
});
await User.create({
  name: "Nav Tester",
  email: "nav@flashfoods.test",
  passwordHash: await bcrypt.hash("navtest123", 10),
  role: "student",
  phone: "9876543210",
});

const { chromium } = await import("@playwright/test");
const browser = await chromium.launch();
const page = await browser.newPage();
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} — ${name}${detail ? `: ${detail}` : ""}`);
};
const base = "http://127.0.0.1:4322";

try {
  await page.goto(`${base}/login`);
  await page.locator('input[name="email"]').fill("nav@flashfoods.test");
  await page.locator('input[name="password"]').fill("navtest123");
  await Promise.all([page.waitForNavigation(), page.locator('button[type="submit"]').first().click()]);

  const widths = [320, 375, 414, 768, 1024, 1280, 1440, 1920];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${base}/`);
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const nav = document.querySelector(".bottom-nav");
      const links = [...nav.querySelectorAll(".bottom-nav__link")];
      const br = nav.getBoundingClientRect();
      const lr = links.map((a) => a.getBoundingClientRect());
      const cs = getComputedStyle(nav);
      const active = nav.querySelector(".bottom-nav__link.is-active");
      const ar = active ? active.getBoundingClientRect() : null;
      const activeCs = active ? getComputedStyle(active) : null;
      const labelCs = getComputedStyle(links[0].querySelector("span"));
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        count: links.length,
        labels: links.map((a) => a.textContent.trim()),
        navRight: Math.round(br.right),
        navLeft: Math.round(br.left),
        navBottom: Math.round(window.innerHeight - br.bottom),
        width: Math.round(br.width),
        height: Math.round(br.height),
        bg: cs.backgroundColor,
        blur: cs.backdropFilter || cs.webkitBackdropFilter || "none",
        radius: parseFloat(cs.borderRadius),
        slotWidths: lr.map((r) => Math.round(r.width)),
        sameHeight: new Set(lr.map((r) => Math.round(r.height))).size === 1,
        activeInside: ar ? ar.left >= br.left && ar.right <= br.right && ar.top >= br.top && ar.bottom <= br.bottom : false,
        activeBg: activeCs ? activeCs.backgroundImage : "",
        labelUnderline: labelCs.textDecorationLine,
        linkUnderline: getComputedStyle(links[0]).textDecorationLine,
        activeWidth: ar ? Math.round(ar.width) : 0,
      };
    });
    const desktop = width >= 768;
    check(`${width}px no horizontal overflow`, m.overflow <= 0, String(m.overflow));
    check(`${width}px four items`, m.count === 4 && m.labels.join(",") === "Home,Browse,Cart,Orders", m.labels.join(","));
    check(`${width}px labels never underlined`, m.labelUnderline === "none" && m.linkUnderline === "none", `${m.linkUnderline}/${m.labelUnderline}`);
    check(`${width}px active background inside its slot`, m.activeInside && m.activeWidth < m.width);
    check(`${width}px equal item heights`, m.sameHeight);
    if (desktop) {
      check(`${width}px clean solid background`, m.bg === "rgb(255, 253, 249)", m.bg);
      check(`${width}px no backdrop blur`, m.blur === "none", m.blur);
      check(`${width}px horizontally centered`, Math.abs(m.navLeft - (width - m.navRight)) <= 1, `${m.navLeft}/${width - m.navRight}`);
      check(`${width}px compact pill`, m.width <= 440 && m.width >= 360 && m.height <= 70, `${m.width}x${m.height}`);
      check(`${width}px rounded container`, m.radius >= 30, String(m.radius));
      check(`${width}px near bottom`, m.navBottom >= 10 && m.navBottom <= 40, String(m.navBottom));
      check(`${width}px orange active gradient`, m.activeBg.includes("linear-gradient"), m.activeBg);
      const slotSpread = Math.max(...m.slotWidths) - Math.min(...m.slotWidths);
      check(`${width}px evenly distributed slots`, slotSpread <= 2, m.slotWidths.join("/"));
    }
    await page.screenshot({ path: path.join(OUT, `nav-${width}.png`), fullPage: false });
  }

  // Destinations and active state.
  for (const [href, label] of [["/", "Home"], ["/shops", "Browse"], ["/cart", "Cart"], ["/orders", "Orders"]]) {
    await page.goto(`${base}${href}`);
    const active = await page.locator(".bottom-nav__link.is-active").textContent().catch(() => "");
    check(`${label} destination + active state`, page.url().endsWith(href) && active.toLowerCase().includes(label.toLowerCase()), active.trim());
  }
  // Cart badge visible with one item.
  await page.goto(`${base}/`);
  await Promise.all([
    page.waitForNavigation(),
    page.locator(".home-dish-card form button[type=submit]").first().click(),
  ]);
  const badge = await page.locator(".bottom-nav .portal-nav__badge").textContent().catch(() => "");
  check("cart badge visible in nav", badge.trim() === "1", badge.trim());
  // Content clearance: spacer keeps footer clear of fixed nav.
  const clearance = await page.evaluate(() => {
    const nav = document.querySelector(".bottom-nav").getBoundingClientRect();
    const spacer = document.querySelector(".bottom-nav-spacer").getBoundingClientRect();
    return Math.round(spacer.height - nav.height);
  });
  check("content clearance spacer", clearance >= 10, String(clearance));
  // Keyboard focus.
  await page.locator(".bottom-nav__link").first().focus();
  const focusOk = await page.evaluate(() => document.activeElement.classList.contains("bottom-nav__link"));
  check("nav links focusable", focusOk);
} finally {
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} nav checks passed`);
  await mongoose.disconnect();
  await mongo.stop();
  process.exit(failed.length ? 1 : 0);
}
