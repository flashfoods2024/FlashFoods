import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");

let browser;

before(async () => {
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
});

async function mountInput(page) {
  await page.setContent('<input id="q" type="search" autocomplete="off" />');
  await page.addScriptTag({ path: path.join(ROOT, "public/js/debounced-input.js") });
  await page.evaluate(() => {
    const input = document.getElementById("q");
    window.calls = [];
    window.bindDebouncedInput(input, () => window.calls.push(input.value));
  });
}

test("search input filters once 250ms after the last keystroke", async () => {
  const page = await browser.newPage();
  try {
    await mountInput(page);
    const input = page.locator("#q");
    await input.focus();
    await page.keyboard.type("abc", { delay: 40 });
    await page.waitForTimeout(120);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.calls), ["abc"]);
  } finally {
    await page.close();
  }
});

test("Enter flushes a pending search immediately without a second run", async () => {
  const page = await browser.newPage();
  try {
    await mountInput(page);
    const input = page.locator("#q");
    await input.fill("enter");
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await input.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.calls), ["enter"]);
    await page.waitForTimeout(320);
    assert.deepEqual(await page.evaluate(() => window.calls), ["enter"]);
  } finally {
    await page.close();
  }
});

test("blur flushes a pending search immediately without a second run", async () => {
  const page = await browser.newPage();
  try {
    await mountInput(page);
    const input = page.locator("#q");
    await input.fill("blur");
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await page.evaluate(() => document.getElementById("q").blur());
    assert.deepEqual(await page.evaluate(() => window.calls), ["blur"]);
    await page.waitForTimeout(320);
    assert.deepEqual(await page.evaluate(() => window.calls), ["blur"]);
  } finally {
    await page.close();
  }
});
