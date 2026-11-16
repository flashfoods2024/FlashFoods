import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/**
 * End-to-end proof for the custom PDF overlay billing system.
 *
 * Runs only against scripts/qa-billing-server.mjs (in-memory Mongo, local
 * storage under temp/, real "Testing" shop so the application's own mock
 * checkout gate applies). No production database, gateway, notification or
 * Cloudinary call is involved.
 */

const ROOT = path.resolve(process.cwd());
const ARTIFACTS = path.join(ROOT, "temp", "billing-e2e");
const fixture = JSON.parse(
  fs.readFileSync(path.join(ROOT, "temp", "qa-billing-fixture.json"), "utf8"),
);

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

async function writeCleanTemplate(fileName, label) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("TESTING CANTEEN", { x: 48, y: 792, size: 18, font, color: rgb(0.1, 0.1, 0.1) });
  page.drawText("GSTIN: 00AAAAA0000A1Z5", { x: 48, y: 774, size: 9, font });
  page.drawText("Tax Invoice", { x: 470, y: 792, size: 12, font });
  // Clean master: labels sit on the left, the value areas used by the default
  // field mapping are left blank (no printed underscores to collide with).
  page.drawText("Invoice No:", { x: 48, y: 760, size: 9, font });
  page.drawText("Date:", { x: 48, y: 744, size: 9, font });
  page.drawText("Bill To:", { x: 48, y: 720, size: 9, font });
  page.drawText("Item", { x: 48, y: 590, size: 9, font });
  page.drawText("Qty", { x: 320, y: 590, size: 9, font });
  page.drawText("Rate", { x: 370, y: 590, size: 9, font });
  page.drawText("Amount", { x: 450, y: 590, size: 9, font });
  page.drawText("Subtotal:", { x: 330, y: 260, size: 9, font });
  page.drawText("Discount:", { x: 330, y: 244, size: 9, font });
  page.drawText("Parcel:", { x: 330, y: 228, size: 9, font });
  page.drawText("Total:", { x: 330, y: 200, size: 11, font });
  page.drawText(label, { x: 48, y: 60, size: 8, font });
  const bytes = Buffer.from(await doc.save());
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.writeFileSync(path.join(ARTIFACTS, fileName), bytes);
  return bytes;
}

function pdfText(filePath) {
  return execFileSync("pdftotext", [filePath, "-"], { encoding: "utf8" });
}

async function login(page, email, password) {
  await page.goto("/login");
  await page.fill("input[name=email]", email);
  await page.fill("input[name=password]", password);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.click("button[type=submit]"),
  ]);
}

async function waitForCanvas(page) {
  await page.waitForFunction(() => {
    const canvas = document.getElementById("billing-canvas");
    if (!canvas || !canvas.width) return false;
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, Math.min(40, canvas.width), Math.min(40, canvas.height)).data;
    return data.some((value) => value !== 0);
  });
}

/**
 * Add a column through the Stage B editor and configure it exactly as a vendor
 * would: name, data field, width, gap, alignment and padding.
 */
async function addColumn(page, config) {
  const before = await page.locator(".column-config-card").count();
  await page.click("#billing-add-column");
  await expect(page.locator(".column-config-card")).toHaveCount(before + 1);
  const card = page.locator(".column-config-card").nth(before);
  if (config.label !== undefined) {
    await card.locator(".column-label-input").fill(config.label);
  }
  if (config.field !== undefined) {
    await card.locator(".column-data-field").selectOption(config.field);
  }
  if (config.width !== undefined) {
    await card.locator(".column-width").fill(String(config.width));
  }
  if (config.gap !== undefined) {
    await card.locator(".column-gap").fill(String(config.gap));
  }
  if (config.align !== undefined) {
    await card.locator(".column-align").selectOption(config.align);
  }
  if (config.paddingLeft !== undefined) {
    await card.locator(".column-padding-left").fill(String(config.paddingLeft));
  }
  if (config.paddingRight !== undefined) {
    await card.locator(".column-padding-right").fill(String(config.paddingRight));
  }
  return card;
}

// The Manage Menu card keeps its submit button in a shared actions row beside
// Reset Template, so it is outside the upload form (linked via form=).
const CARD_UPLOAD_FORM = "#billing-upload-form";
const CARD_UPLOAD_BUTTON = '.billing-actions-row button[form="billing-upload-form"]';

async function uploadTemplate(page, formSelector, name, buffer, submitSelector) {
  await page.setInputFiles(`${formSelector} input[name=template]`, {
    name,
    mimeType: "application/pdf",
    buffer,
  });
  const [response] = await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.click(submitSelector || `${formSelector} button[type=submit]`),
  ]);
  return response;
}

const post = (api, url, data = {}) =>
  api.post(url, { form: data, maxRedirects: 0, headers: { Accept: "text/html" } });

const placeOrder = async (api, menuItemId) => {
  const added = await post(api, "/cart/add", { menuItemId, quantity: "1" });
  expect(added.status()).toBeLessThan(400);
  const checkout = await post(api, "/orders/checkout", { orderType: "dinein" });
  expect(checkout.status()).toBe(302);
  return new URL(checkout.headers().location, fixture.baseUrl).pathname.split("/").pop();
};

test.describe.serial("custom billing template on the Testing shop", () => {
  test("vendor configures, sample renders, eligible order is invoiced, fallbacks hold", async ({
    browser,
  }) => {
    const pageErrors = [];
    const vendorContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const vendorPage = await vendorContext.newPage();
    vendorPage.on("pageerror", (error) =>
      pageErrors.push({ page: "vendor", message: error.message, stack: error.stack }),
    );

    // 1. Vendor authentication and card placement.
    await login(vendorPage, fixture.vendorEmail, fixture.password);
    await vendorPage.goto("/vendor/menu");
    const menuText = await vendorPage.locator("main").innerText();
    const pickupIdx = menuText.indexOf("Pickup Slots");
    const billingIdx = menuText.indexOf("Billing Template");
    const hoursIdx = menuText.indexOf("Operating Hours");
    expect(pickupIdx).toBeGreaterThan(-1);
    expect(billingIdx).toBeGreaterThan(pickupIdx);
    if (hoursIdx > -1) expect(billingIdx).toBeLessThan(hoursIdx);

    // 2. Upload the clean master PDF through the card.
    const templateOne = await writeCleanTemplate("clean-template.pdf", "master template v1");
    const uploadResponse = await uploadTemplate(
      vendorPage,
      CARD_UPLOAD_FORM,
      "clean-template.pdf",
      templateOne,
      CARD_UPLOAD_BUTTON,
    );
    expect(uploadResponse.status()).toBeLessThan(400);
    await expect(vendorPage.locator(".flash--success")).toContainText("Invoice PDF uploaded");

    // 3. PDF.js preview must actually paint the vendor's document.
    await vendorPage.goto("/vendor/menu/billing-template");
    await waitForCanvas(vendorPage);
    const canvasSize = await vendorPage.evaluate(() => {
      const canvas = document.getElementById("billing-canvas");
      return { width: canvas.width, height: canvas.height };
    });
    expect(canvasSize.width).toBeGreaterThan(100);

    // 4. Stage A: default field positions and an EMPTY item table. Placing the
    // table must not create any column.
    await vendorPage.click("#billing-defaults");
    await expect(vendorPage.locator("#billing-table-info")).toContainText("Table at X 48");
    await expect(vendorPage.locator("#billing-columns-empty")).toBeVisible();
    await expect(vendorPage.locator("#billing-columns-empty")).toHaveText("No columns added yet.");
    await expect(vendorPage.locator(".column-config-card")).toHaveCount(0);
    await expect(vendorPage.locator("#billing-table-width-text")).toContainText(
      "Used: 0 pt",
    );
    // Stage A evidence: an empty table area and no column cards at all.
    await vendorPage.locator("#billing-canvas").scrollIntoViewIfNeeded();
    await vendorPage.screenshot({ path: path.join(ARTIFACTS, "f17-stage-a-empty-table.png") });

    // 4a. Stage B: the vendor builds the table column by column.
    await addColumn(vendorPage, { field: "serial", label: "#", width: 35, gap: 5, align: "center" });
    await addColumn(vendorPage, {
      field: "description",
      label: "Description",
      width: 190,
      gap: 8,
      align: "left",
      paddingLeft: 2,
    });
    await addColumn(vendorPage, { field: "quantity", label: "Qty", width: 45, gap: 5, align: "center" });
    await addColumn(vendorPage, { field: "unitRate", label: "Rate", width: 65, gap: 8, align: "right" });
    await addColumn(vendorPage, {
      field: "lineAmount",
      label: "Amount",
      width: 75,
      gap: 0,
      align: "right",
      paddingRight: 2,
    });
    await expect(vendorPage.locator(".column-config-card")).toHaveCount(5);
    // 35+5 + 190+8 + 45+5 + 65+8 + 75 = 436 of the 523 pt default table.
    await expect(vendorPage.locator("#billing-table-width-text")).toHaveText(
      "Table width: 523 pt | Used: 436 pt | Remaining: 87 pt",
    );
    // Stage B evidence: guides inside the table, labels in the ruler strip,
    // never over the vendor's printed headings.
    await vendorPage.locator("#billing-canvas").scrollIntoViewIfNeeded();
    await vendorPage.screenshot({ path: path.join(ARTIFACTS, "f17-stage-b-desktop.png") });

    const [saveRequest, saveResponse] = await Promise.all([
      vendorPage.waitForRequest((request) => request.url().endsWith("/mapping")),
      vendorPage.waitForResponse((response) => response.url().endsWith("/mapping")),
      vendorPage.click("#billing-save"),
    ]);
    const savePayload = saveRequest.postDataJSON();
    const saveResult = await saveResponse.json();
    await expect(vendorPage.locator("#billing-feedback")).toContainText("Layout saved.");
    await vendorPage.reload();
    await waitForCanvas(vendorPage);
    // PDF.js paints before its render promise resolves, so the editor's field
    // list appears a moment after the canvas. Wait for the rendered table info
    // (auto-retrying) instead of sampling the list too early.
    await expect(vendorPage.locator("#billing-table-info")).toContainText("Table at X 48");
    const placedFields = await vendorPage.locator("#billing-field-list li").count();
    expect(placedFields).toBeGreaterThanOrEqual(6);
    expect(saveResult.ok).toBe(true);
    expect(Object.keys(savePayload.mapping.fields).length).toBeGreaterThanOrEqual(6);
    expect(savePayload.mapping.itemTable.columns).toHaveLength(5);

    // The five configured columns survive the round-trip with their geometry.
    const persistedColumns = await vendorPage.evaluate(() =>
      JSON.parse(document.getElementById("billing-config").textContent).mapping.itemTable
        .columns,
    );
    expect(persistedColumns.map((column) => column.field)).toEqual([
      "serial",
      "description",
      "quantity",
      "unitRate",
      "lineAmount",
    ]);
    expect(persistedColumns.map((column) => column.x)).toEqual([48, 88, 286, 336, 409]);
    await expect(vendorPage.locator(".column-config-card")).toHaveCount(5);

    // 4b. Dragging a boundary changes that column's width and nothing else.
    const widthBefore = Number(
      await vendorPage.locator(".column-config-card").nth(1).locator(".column-width").inputValue(),
    );
    await vendorPage.locator("#billing-canvas").scrollIntoViewIfNeeded();
    const dragStart = await vendorPage.evaluate(() => {
      const config = JSON.parse(document.getElementById("billing-config").textContent);
      const table = config.mapping.itemTable;
      const column = table.columns[1];
      const page = config.pageSizes[0];
      const canvas = document.getElementById("billing-canvas");
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + ((column.x + column.width) / page.width) * rect.width,
        y: rect.top + ((page.height - (table.originY - 18)) / page.height) * rect.height,
      };
    });
    await vendorPage.mouse.move(dragStart.x, dragStart.y);
    await vendorPage.mouse.down();
    await vendorPage.mouse.move(dragStart.x + 24, dragStart.y, { steps: 5 });
    await vendorPage.mouse.up();
    const widthAfter = Number(
      await vendorPage.locator(".column-config-card").nth(1).locator(".column-width").inputValue(),
    );
    expect(widthAfter).toBeGreaterThan(widthBefore);
    // Table origin is untouched by a column drag.
    await expect(vendorPage.locator("#billing-table-x")).toHaveText("48 pt");
    // Discard the drag: reload restores the saved geometry.
    await vendorPage.reload();
    await waitForCanvas(vendorPage);

    // 4c. An overflowing layout is refused by name, never silently rescaled.
    await vendorPage
      .locator(".column-config-card")
      .nth(1)
      .locator(".column-width")
      .fill("800");
    await expect(vendorPage.locator("#billing-table-width-text")).toContainText("Overflow:");
    await vendorPage.click("#billing-save");
    await expect(vendorPage.locator("#billing-feedback")).toContainText("does not fit inside the table");
    await expect(vendorPage.locator("#billing-feedback")).toHaveClass(/billing-status--err/);
    await expect(vendorPage.locator(".column-config-card.is-error")).toHaveCount(1);
    await vendorPage.reload();
    await waitForCanvas(vendorPage);
    await expect(vendorPage.locator(".column-config-card")).toHaveCount(5);
    await expect(vendorPage.locator("#billing-table-width-text")).toContainText("Used: 436 pt");

    // 4b. Selecting a placed field edits that exact field, and an impossible box
    // is reported by name instead of a generic "a value is too long".
    await vendorPage.selectOption("#billing-field-select", "amountInWords");
    // The amount-in-words suffix is configurable because vendor masters differ:
    // some already print "Rupees only" next to the empty value box.
    await expect(vendorPage.locator("#billing-words-style-wrap")).toBeVisible();
    await expect(vendorPage.locator("#billing-maxlines")).toHaveValue("3");
    await vendorPage.fill("#billing-maxwidth", "180");
    await vendorPage.fill("#billing-maxlines", "1");
    const [narrowRequest, narrowResponse] = await Promise.all([
      vendorPage.waitForRequest((request) => request.url().endsWith("/mapping")),
      vendorPage.waitForResponse((response) => response.url().endsWith("/mapping")),
      vendorPage.click("#billing-save"),
    ]);
    expect((await narrowResponse.json()).ok).toBe(true);
    expect(narrowRequest.postDataJSON().mapping.fields.amountInWords.maxWidth).toBe(180);
    expect(narrowRequest.postDataJSON().mapping.fields.amountInWords.maxLines).toBe(1);

    await vendorPage.click("#billing-preview");
    await expect(vendorPage.locator("#billing-feedback")).toContainText("Amount in words");
    await expect(vendorPage.locator("#billing-feedback")).toContainText("2 lines");
    await expect(vendorPage.locator("#billing-field-list li.is-error")).toContainText(
      "Amount in words",
    );

    // 4c. Correcting the same field in place must succeed without losing the
    // other configured positions.
    await vendorPage.fill("#billing-maxwidth", "460");
    await vendorPage.fill("#billing-maxlines", "3");
    await expect(vendorPage.locator("#billing-field-list")).toContainText("3 lines");
    await expect(vendorPage.locator("#billing-field-list li")).toHaveCount(placedFields);

    // Record an explicit suffix choice; it must round-trip through the server.
    await vendorPage.selectOption("#billing-words-style", "wordsOnly");

    // 5. Sample invoice (same generator, sample mode), then visual/text checks.
    const config = JSON.parse(await vendorPage.locator("#billing-config").innerText());
    const versionId = config.versionId;
    expect(versionId).toHaveLength(24);

    // In case the update-to-draft flow left the preview button out of view after
    // the page adopted the new working draft, make sure it is clickable.
    await vendorPage.locator("#billing-preview").scrollIntoViewIfNeeded();
    await vendorPage.click("#billing-preview");
    await expect(vendorPage.locator("#billing-feedback")).toContainText(
      "Sample invoice generated",
    );

    // Both settings must survive the server round-trip, not just the DOM.
    await vendorPage.goto("/vendor/menu/billing-template");
    await waitForCanvas(vendorPage);
    await vendorPage.selectOption("#billing-field-select", "amountInWords");
    await expect(vendorPage.locator("#billing-words-style")).toHaveValue("wordsOnly");
    const persisted = JSON.parse(
      await vendorPage.locator("#billing-config").innerText(),
    );
    expect(persisted.mapping.fields.amountInWords.wordsStyle).toBe("wordsOnly");
    expect(
      persisted.mapping.itemTable.columns.some(
        (column) => column.field === "serial" && column.enabled,
      ),
    ).toBe(true);
    expect(persisted.mapping.itemTable.tableWidth).toBe(523);

    const sampleResponse = await vendorContext.request.get(
      `/vendor/menu/billing-template/sample.pdf?version=${versionId}`,
    );
    expect(sampleResponse.status()).toBe(200);
    expect(sampleResponse.headers()["content-type"]).toContain("application/pdf");
    expect(sampleResponse.headers()["cache-control"]).toContain("no-store");
    const sampleBytes = await sampleResponse.body();
    const samplePath = path.join(ARTIFACTS, "sample-invoice.pdf");
    fs.writeFileSync(samplePath, sampleBytes);
    expect(sampleBytes.subarray(0, 5).toString()).toBe("%PDF-");
    execFileSync("pdftoppm", ["-png", "-r", "110", "-f", "1", "-l", "1", samplePath, path.join(ARTIFACTS, "sample-page")]);

    // 5b. The two-stage editor is usable on phones: cards stack, nothing
    // overflows horizontally, and adding a column still works.
    for (const viewport of [
      { width: 393, height: 852 },
      { width: 414, height: 896 },
    ]) {
      const mobile = await browser.newContext({ viewport });
      const mobilePage = await mobile.newPage();
      await login(mobilePage, fixture.vendorEmail, fixture.password);
      await mobilePage.goto("/vendor/menu/billing-template");
      await waitForCanvas(mobilePage);
      await expect(mobilePage.locator(".column-config-card")).toHaveCount(5);
      const before = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(before).toBeLessThanOrEqual(1);
      await mobilePage.locator("#billing-add-column").scrollIntoViewIfNeeded();
      await mobilePage.click("#billing-add-column");
      await expect(mobilePage.locator(".column-config-card")).toHaveCount(6);
      const after = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(after).toBeLessThanOrEqual(1);
      await mobilePage.locator("#billing-canvas").scrollIntoViewIfNeeded();
      await mobilePage.screenshot({
        path: path.join(ARTIFACTS, `f17-editor-${viewport.width}x${viewport.height}.png`),
      });
      await mobilePage.locator("#billing-add-column").scrollIntoViewIfNeeded();
      await mobilePage.screenshot({
        path: path.join(
          ARTIFACTS,
          `f17-editor-${viewport.width}x${viewport.height}-columns.png`,
        ),
      });
      await mobile.close();
    }

    // 6. Activate the template.
    await vendorPage.click("#billing-activate");
    await vendorPage.waitForFunction(
      () => document.body.innerText.includes("Active template v"),
      null,
      { timeout: 20_000 },
    );

    // 6a. The activated template is read-only: it offers Update Template and
    // nothing that could write to the frozen version.
    await vendorPage.goto("/vendor/menu/billing-template");
    await waitForCanvas(vendorPage);
    await expect(vendorPage.locator("#billing-update")).toBeVisible();
    await expect(vendorPage.locator("#billing-save")).toHaveCount(0);
    await expect(vendorPage.locator("#billing-preview")).toHaveCount(0);
    await expect(vendorPage.locator("#billing-activate")).toHaveCount(0);

    // 6b. Update Template persists the CURRENT editor state (row height 21 ->
    // 19) into one editable draft, then reopens that exact draft.
    await vendorPage.fill("#billing-rowheight", "19");
    await vendorPage.locator("#billing-rowheight").dispatchEvent("change");
    await expect(vendorPage.locator("#billing-table-info")).toContainText("rows of 19 pt");

    const updateRequestPromise = vendorPage.waitForRequest((request) =>
      request.url().endsWith("/billing-template/update"),
    );
    const updateResponsePromise = vendorPage.waitForResponse((response) =>
      response.url().endsWith("/billing-template/update"),
    );
    await vendorPage.click("#billing-update");
    const updateRequest = await updateRequestPromise;
    const updateResponse = await updateResponsePromise;
    const updateResult = await updateResponse.json();
    const updatePayload = updateRequest.postDataJSON();
    expect(updateResult.ok).toBe(true);
    expect(updatePayload.mapping.itemTable.rowHeight).toBe(19);
    const draftVersionId = updateResult.versionId;
    expect(draftVersionId).toHaveLength(24);

    // The reloaded editor is the draft: same version id, same row height, same
    // columns, and all draft actions available.
    await vendorPage.waitForFunction(
      () => document.getElementById("billing-save") !== null,
      null,
      { timeout: 20_000 },
    );
    await waitForCanvas(vendorPage);
    await expect(vendorPage.locator("#billing-rowheight")).toHaveValue("19");
    await expect(vendorPage.locator("#billing-update")).toHaveCount(0);
    const draftConfig = JSON.parse(
      await vendorPage.locator("#billing-config").innerText(),
    );
    expect(draftConfig.editorMode).toBe("draft");
    expect(draftConfig.versionId).toBe(draftVersionId);
    expect(draftConfig.mapping.itemTable.rowHeight).toBe(19);
    expect(draftConfig.mapping.itemTable.columns.map((column) => column.width)).toEqual([
      35, 190, 45, 65, 75,
    ]);

    // 6c. Save positions writes to the same draft and survives a reload.
    await vendorPage.click("#billing-save");
    await expect(vendorPage.locator("#billing-feedback")).toContainText("Layout saved.");
    await vendorPage.reload();
    await waitForCanvas(vendorPage);
    await expect(vendorPage.locator("#billing-rowheight")).toHaveValue("19");
    const savedDraft = JSON.parse(
      await vendorPage.locator("#billing-config").innerText(),
    );
    expect(savedDraft.versionId).toBe(draftVersionId);
    expect(savedDraft.mapping.itemTable.rowHeight).toBe(19);

    // 6d. The draft needs a sample before it can replace the live template.
    await vendorPage.click("#billing-preview");
    await expect(vendorPage.locator("#billing-feedback")).toContainText(
      "Sample invoice generated",
    );
    await vendorPage.click("#billing-activate");
    await vendorPage.waitForFunction(
      () => document.body.innerText.includes("Active template v"),
      null,
      { timeout: 20_000 },
    );
    await vendorPage.goto("/vendor/menu/billing-template");
    await waitForCanvas(vendorPage);
    await expect(vendorPage.locator("#billing-rowheight")).toHaveValue("19");
    const reactivated = JSON.parse(
      await vendorPage.locator("#billing-config").innerText(),
    );
    expect(reactivated.editorMode).toBe("active-readonly");
    expect(reactivated.versionId).toBe(draftVersionId);
    expect(reactivated.mapping.itemTable.rowHeight).toBe(19);

    // 7. Student places an order with the application's restricted mock checkout.
    const studentContext = await browser.newContext({ viewport: { width: 393, height: 852 } });
    const studentPage = await studentContext.newPage();
    studentPage.on("pageerror", (error) =>
      pageErrors.push({ page: "student", message: error.message, stack: error.stack }),
    );
    await login(studentPage, fixture.studentEmail, fixture.password);
    const studentApi = studentContext.request;
    const orderId = await placeOrder(studentApi, fixture.menuItemIds[0]);

    await studentPage.goto(`/orders/${orderId}`);
    await expect(studentPage.locator("h2", { hasText: "Items" })).toBeVisible();
    await expect(studentPage.locator("text=QA Burger")).toBeVisible();
    await expect(studentPage.locator('a[href$="/invoice"]')).toHaveCount(0);

    // 8. Vendor accepts, prepares, and completes pickup with the OTP path.
    const vendorApi = vendorContext.request;
    expect((await post(vendorApi, `/vendor/orders/${orderId}/accept`)).status()).toBe(302);
    expect((await post(vendorApi, `/vendor/orders/${orderId}/ready`)).status()).toBe(302);

    await studentPage.reload();
    const otp = (await studentPage.locator(".otp-box__code").innerText()).replace(/\D/g, "");
    expect(otp).toHaveLength(6);
    await expect(studentPage.locator('a[href$="/invoice"]')).toHaveCount(0);
    expect((await post(vendorApi, "/vendor/verify", { otp })).status()).toBe(302);

    // 9. Invoice is issued once and the existing order page gains the action.
    await studentPage.reload();
    const invoiceLink = studentPage.locator('a[href$="/invoice"]');
    await expect(invoiceLink).toHaveCount(1);
    await expect(invoiceLink).toContainText("View Invoice");
    await expect(
      studentPage.locator('a[href$="/invoice?download=1"][download]'),
    ).toHaveText("Download PDF");
    const target = await invoiceLink.boundingBox();
    expect(target?.height ?? 0).toBeGreaterThanOrEqual(44);
    const horizontalOverflow = await studentPage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(horizontalOverflow).toBeLessThanOrEqual(1);

    const invoiceResponse = await studentApi.get(`/orders/${orderId}/invoice`);
    expect(invoiceResponse.status()).toBe(200);
    expect(invoiceResponse.headers()["content-type"]).toContain("application/pdf");
    expect(invoiceResponse.headers()["cache-control"]).toContain("no-store");
    expect(invoiceResponse.headers()["x-content-type-options"]).toBe("nosniff");
    const invoiceBytes = await invoiceResponse.body();
    const invoicePath = path.join(ARTIFACTS, "order-invoice.pdf");
    fs.writeFileSync(invoicePath, invoiceBytes);
    const invoiceText = pdfText(invoicePath);
    expect(invoiceText).toContain("QA Burger");
    expect(invoiceText).toMatch(/INV-testing-\d{6}/);

    // 10. Repeat requests return identical bytes and one invoice record.
    const invoiceSha = sha256(invoiceBytes);
    for (let i = 0; i < 3; i += 1) {
      const again = await studentApi.get(`/orders/${orderId}/invoice`);
      expect(again.status()).toBe(200);
      expect(sha256(await again.body())).toBe(invoiceSha);
    }
    await vendorPage.goto("/vendor/menu");
    await expect(vendorPage.locator("#billing-template-card")).toContainText("1 invoice(s) issued");

    // 10a. Vendor expands the completed order and downloads its existing bill.
    await vendorPage.goto("/vendor/orders/completed");
    const billCard = vendorPage.locator(
      `.vendor-order-card:has(a[href="/vendor/orders/${orderId}"])`,
    );
    await billCard.locator("summary").click();
    const billLink = billCard.locator('a:has-text("Generate / Download Bill")');
    await expect(billLink).toHaveAttribute(
      "href",
      `/vendor/orders/${orderId}/invoice?download=1`,
    );
    const [billDownload] = await Promise.all([
      vendorPage.waitForEvent("download"),
      billLink.click(),
    ]);
    expect(billDownload.suggestedFilename()).toMatch(
      /^invoice-INV-testing-\d{6}\.pdf$/,
    );

    // 11. Replacing the template must not change historical invoices.
    const templateTwo = await writeCleanTemplate("clean-template-v2.pdf", "master template v2");
    await vendorPage.goto("/vendor/menu/billing-template");
    const replaceResponse = await uploadTemplate(
      vendorPage,
      'form[action$="/upload"]',
      "clean-template-v2.pdf",
      templateTwo,
    );
    expect(replaceResponse.status()).toBeLessThan(400);
    const unchanged = await studentApi.get(`/orders/${orderId}/invoice`);
    expect(sha256(await unchanged.body())).toBe(invoiceSha);

    // 12. Removal keeps issued invoices and makes new orders use the default bill.
    expect(
      (await post(vendorApi, "/vendor/menu/billing-template/remove")).status(),
    ).toBe(302);
    const stillThere = await studentApi.get(`/orders/${orderId}/invoice`);
    expect(stillThere.status()).toBe(200);
    expect(sha256(await stillThere.body())).toBe(invoiceSha);

    const secondOrderId = await placeOrder(studentApi, fixture.menuItemIds[1]);
    expect((await post(vendorApi, `/vendor/orders/${secondOrderId}/accept`)).status()).toBe(302);
    expect((await post(vendorApi, `/vendor/orders/${secondOrderId}/ready`)).status()).toBe(302);
    await studentPage.goto(`/orders/${secondOrderId}`);
    const secondOtp = (await studentPage.locator(".otp-box__code").innerText()).replace(/\D/g, "");
    expect((await post(vendorApi, "/vendor/verify", { otp: secondOtp })).status()).toBe(302);

    await studentPage.goto(`/orders/${secondOrderId}`);
    await expect(studentPage.locator("text=QA Coffee")).toBeVisible();
    await expect(studentPage.locator('a[href$="/invoice"]')).toHaveCount(0);
    const refused = await studentApi.get(`/orders/${secondOrderId}/invoice`, {
      maxRedirects: 0,
    });
    expect(refused.status()).toBe(302);

    // 13. Role boundaries stay enforced.
    const studentUpload = await studentApi.post("/vendor/menu/billing-template/upload", {
      multipart: { template: { name: "x.pdf", mimeType: "application/pdf", buffer: templateOne } },
      maxRedirects: 0,
    });
    expect(studentUpload.status()).toBe(302);
    const rival = await browser.newContext();
    const rivalPage = await rival.newPage();
    await login(rivalPage, fixture.vendor2Email, fixture.password);
    const foreign = await rival.request.get(
      `/vendor/menu/billing-template/file?version=${versionId}`,
      { maxRedirects: 0 },
    );
    expect(foreign.status()).toBe(302);

    // 14. A shop that never uploaded a template keeps the default bill.
    const plainPage = await studentContext.newPage();
    await plainPage.goto(`/orders/${fixture.plainOrderId}`);
    await expect(plainPage.locator("text=Plain Item")).toBeVisible();
    await expect(plainPage.locator('a[href$="/invoice"]')).toHaveCount(0);

    // 15. Uploaded-but-unconfigured template also keeps the default bill.
    const plainVendorContext = await browser.newContext();
    const plainVendorPage = await plainVendorContext.newPage();
    await login(plainVendorPage, fixture.plainVendorEmail, fixture.password);
    await plainVendorPage.goto("/vendor/menu");
    await uploadTemplate(
      plainVendorPage,
      CARD_UPLOAD_FORM,
      "plain-template.pdf",
      templateOne,
      CARD_UPLOAD_BUTTON,
    );
    await expect(plainVendorPage.locator("#billing-template-card")).toContainText(
      "Uploaded — configure fields",
    );
    await plainPage.reload();
    await expect(plainPage.locator('a[href$="/invoice"]')).toHaveCount(0);
    const plainInvoice = await studentApi.get(`/orders/${fixture.plainOrderId}/invoice`, {
      maxRedirects: 0,
    });
    expect(plainInvoice.status()).toBe(302);

    expect(pageErrors).toEqual([]);
    fs.writeFileSync(
      path.join(ARTIFACTS, "e2e-summary.json"),
      JSON.stringify(
        {
          versionId,
          orderId,
          invoiceSha256: invoiceSha,
          invoiceBytes: invoiceBytes.length,
          sampleBytes: sampleBytes.length,
          placedFields,
          secondOrderId,
        },
        null,
        2,
      ),
    );

    await studentContext.close();
    await vendorContext.close();
    await rival.close();
    await plainVendorContext.close();
  });

  test("vendor resets the billing template behind a typed confirmation", async ({ browser }) => {
    const summary = JSON.parse(
      fs.readFileSync(path.join(ARTIFACTS, "e2e-summary.json"), "utf8"),
    );
    const pageErrors = [];
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push({ page: "vendor", message: error.message }));

    await login(page, fixture.vendorEmail, fixture.password);
    await page.goto("/vendor/menu");

    // 1. Reset sits immediately beside Upload PDF in the billing card.
    const card = page.locator("#billing-template-card");
    const resetBtn = page.locator("[data-billing-reset]");
    const uploadBtn = page.locator(CARD_UPLOAD_BUTTON);
    await expect(resetBtn).toBeVisible();
    await expect(resetBtn).toHaveText("Reset Template");
    await expect(resetBtn).toHaveClass(/btn--danger/);
    const uploadBox = await uploadBtn.boundingBox();
    const resetBox = await resetBtn.boundingBox();
    expect(Math.abs(uploadBox.y - resetBox.y)).toBeLessThan(4);
    expect(resetBox.x).toBeGreaterThan(uploadBox.x);
    await card.screenshot({ path: path.join(ARTIFACTS, "reset-ui-card-before.png") });

    // 2. The destructive action needs an explicit typed confirmation.
    await resetBtn.click();
    const modal = page.locator("#billing-reset-modal");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Reset Billing Template?");
    await expect(modal).toContainText(
      "This will remove your current billing template configuration, deactivate the active template and delete obsolete uploaded template PDFs. Previously issued invoices and their historical records will remain safe.",
    );
    const confirmBtn = modal.locator("[data-billing-reset-confirm]");
    const confirmInput = modal.locator("[data-billing-reset-input]");
    await expect(confirmBtn).toBeDisabled();
    await confirmInput.fill("RES");
    await expect(confirmBtn).toBeDisabled();
    await confirmInput.fill("RESET");
    await expect(confirmBtn).toBeEnabled();
    await modal.screenshot({ path: path.join(ARTIFACTS, "reset-ui-modal.png") });

    // 3. Confirm: loading state, then the card returns to a clean upload state.
    await confirmBtn.click();
    await expect(page.locator("[data-billing-reset-feedback]")).toContainText(
      "Billing template reset successfully. Upload a new PDF to begin.",
    );
    await expect(page.locator("[data-billing-status]")).toContainText("No template uploaded");
    await expect(modal).toBeHidden();
    await expect(resetBtn).toBeHidden();
    await expect(page.locator("[data-billing-settings]")).toBeHidden();
    await expect(page.locator(`${CARD_UPLOAD_FORM} input[name=template]`)).toBeVisible();
    // Only the card is refreshed: the rest of the Manage Menu is still there.
    await expect(page.getByRole("heading", { name: "Operating Hours" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pickup Slots" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Discount" })).toBeVisible();
    await card.screenshot({ path: path.join(ARTIFACTS, "reset-ui-card-after.png") });

    // 4. The already-issued invoice is byte-identical and still numbers the
    // same after the reset.
    const invoiceResponse = await context.request.get(
      `/vendor/orders/${summary.orderId}/invoice`,
    );
    expect(invoiceResponse.status()).toBe(200);
    expect(sha256(await invoiceResponse.body())).toBe(summary.invoiceSha256);

    // 5. The vendor can immediately upload and configure a fresh PDF.
    const freshTemplate = await writeCleanTemplate(
      "post-reset-template.pdf",
      "master template after reset",
    );
    const uploadResponse = await uploadTemplate(
      page,
      CARD_UPLOAD_FORM,
      "post-reset-template.pdf",
      freshTemplate,
      CARD_UPLOAD_BUTTON,
    );
    expect(uploadResponse.status()).toBeLessThan(400);
    await expect(page.locator("#billing-template-card")).toContainText(
      "Uploaded — configure fields",
    );
    await page.goto("/vendor/menu/billing-template");
    await waitForCanvas(page);
    const versionsText = await page.locator("main").innerText();
    expect(versionsText).not.toContain("archived");

    // 6. Mobile layouts stack the two actions without horizontal overflow.
    for (const viewport of [
      { width: 393, height: 852 },
      { width: 414, height: 896 },
    ]) {
      const mobile = await browser.newContext({ viewport });
      const mobilePage = await mobile.newPage();
      await login(mobilePage, fixture.vendorEmail, fixture.password);
      await mobilePage.goto("/vendor/menu");
      const mobileUpload = await mobilePage.locator(CARD_UPLOAD_BUTTON).boundingBox();
      const mobileReset = await mobilePage.locator("[data-billing-reset]").boundingBox();
      expect(mobileReset.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(mobileUpload.width - mobileReset.width)).toBeLessThan(2);
      expect(mobileReset.y).toBeGreaterThanOrEqual(mobileUpload.y + mobileUpload.height - 2);
      const overflow = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);

      await mobilePage.locator("[data-billing-reset]").click();
      await expect(mobilePage.locator("#billing-reset-modal")).toBeVisible();
      const panel = await mobilePage.locator(".billing-modal__panel").boundingBox();
      expect(panel.width).toBeLessThanOrEqual(viewport.width);
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.y).toBeGreaterThanOrEqual(0);
      await mobilePage.screenshot({
        path: path.join(ARTIFACTS, `reset-ui-${viewport.width}x${viewport.height}.png`),
      });
      await mobile.close();
    }

    expect(pageErrors).toEqual([]);
    await context.close();
  });
});
