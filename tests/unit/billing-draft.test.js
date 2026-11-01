import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { PDFDocument } from "pdf-lib";
import { MongoMemoryServer } from "mongodb-memory-server-core";

process.env.BILLING_STORAGE_DIR = path.join(
  os.tmpdir(),
  `flashfoods-draft-test-${Date.now()}`,
);

const { Shop } = await import("../../models/Shop.js");
const { InvoiceTemplate } = await import("../../models/InvoiceTemplate.js");
const {
  activateVersion,
  createTemplateVersion,
  findWorkingDraft,
  getActiveVersion,
  renderSampleInvoice,
  saveMapping,
  transitionToEditableDraft,
} = await import("../../utils/invoice/template-service.js");
const { resolveActiveTemplate } = await import(
  "../../utils/invoice/invoice-resolver.js"
);

let mongo;
let shopSeq = 0;

async function freshShop() {
  shopSeq += 1;
  return Shop.create({
    name: `Draft Canteen ${shopSeq}`,
    slug: `draft-shop-${shopSeq}`,
    isOpen: true,
  });
}

let pdfSeq = 0;
async function makePdfBytes() {
  pdfSeq += 1;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawText(`DRAFT TEST ${pdfSeq}`, { x: 48, y: 800, size: 14 });
  return Buffer.from(await doc.save());
}

/**
 * The exact shape the browser editor posts: ids, padding, enabled flags and
 * every geometry value the UI exposes.
 */
function mappingPayload(overrides = {}) {
  const { rowHeight = 21, table = {}, columns = [], ...rest } = overrides;
  return {
    schemaVersion: 3,
    page: 0,
    taxMode: "none",
    fields: {
      invoiceNumber: { x: 500, y: 760, align: "right", fontSize: 10, font: "bold", maxWidth: 150, maxLines: 1 },
      invoiceDate: { x: 500, y: 744, align: "right", fontSize: 9, font: "regular", maxWidth: 150, maxLines: 1 },
      customerName: { x: 48, y: 720, align: "left", fontSize: 10, font: "medium", maxWidth: 240, maxLines: 1 },
      subtotal: { x: 500, y: 300, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      total: { x: 500, y: 270, align: "right", fontSize: 12, font: "bold", maxWidth: 160, maxLines: 1 },
      amountInWords: { x: 48, y: 220, align: "left", fontSize: 9, font: "regular", maxWidth: 420, maxLines: 3 },
    },
    itemTable: {
      originX: 48,
      originY: 580,
      tableWidth: 500,
      rowHeight,
      maxRowsFirstPage: 10,
      baselineOffsetFromRowTop: 11,
      ...table,
      columns: columns.length
        ? columns
        : [
            { id: "c1", field: "serial", label: "#", width: 35, gapAfter: 5, align: "center" },
            { id: "c2", field: "description", label: "Description", width: 190, gapAfter: 8, align: "left" },
            { id: "c3", field: "quantity", label: "Qty", width: 45, gapAfter: 5, align: "center" },
            { id: "c4", field: "unitRate", label: "Rate", width: 65, gapAfter: 8, align: "right" },
            { id: "c5", field: "lineAmount", label: "Amount", width: 75, gapAfter: 0, align: "right" },
          ],
    },
    continuationTotals: {
      subtotal: { x: 420, y: 180, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      total: { x: 420, y: 150, align: "right", fontSize: 12, font: "bold", maxWidth: 160, maxLines: 1 },
      amountInWords: { x: 48, y: 110, align: "left", fontSize: 9, font: "regular", maxWidth: 400, maxLines: 3 },
    },
    ...rest,
  };
}

async function uploadVersion(shop) {
  const created = await createTemplateVersion({
    shopId: shop._id,
    bytes: await makePdfBytes(),
    originalFileName: "draft-template.pdf",
  });
  assert.equal(created.ok, true, created.reason);
  return created.version;
}

async function configureAndActivate(shop, versionId, mapping = mappingPayload()) {
  const saved = await saveMapping({
    shopId: shop._id,
    versionId,
    rawMapping: mapping,
  });
  assert.equal(saved.ok, true, saved.reason);
  const shopDoc = await Shop.findById(shop._id).lean();
  const preview = await renderSampleInvoice({
    shopId: shop._id,
    versionId,
    shop: shopDoc,
  });
  assert.equal(preview.ok, true, preview.reason);
  const activated = await activateVersion({ shopId: shop._id, versionId });
  assert.equal(activated.ok, true, activated.reason);
}

async function loadTemplate(shop) {
  return InvoiceTemplate.findOne({ shop: shop._id });
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([Shop.init(), InvoiceTemplate.init()]);
});

after(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  await fs.rm(process.env.BILLING_STORAGE_DIR, { recursive: true, force: true });
});

test("update template creates one editable draft and never mutates the active version", async () => {
  const shop = await freshShop();
  const uploaded = await uploadVersion(shop);
  await configureAndActivate(shop, uploaded._id);

  const activeBefore = getActiveVersion(await loadTemplate(shop));
  assert.equal(activeBefore.status, "active");
  assert.equal(activeBefore.mapping.itemTable.rowHeight, 21);

  const changed = mappingPayload({
    rowHeight: 19,
    columns: [
      { id: "c1", field: "description", label: "Item", width: 250, gapAfter: 12, align: "left" },
      { id: "c2", field: "lineAmount", label: "Amount", width: 90, gapAfter: 0, align: "right" },
    ],
  });
  const transition = await transitionToEditableDraft({
    shopId: shop._id,
    incomingMapping: changed,
  });

  assert.equal(transition.ok, true, transition.reason);
  assert.notEqual(transition.versionId, String(activeBefore._id));

  const template = await loadTemplate(shop);
  assert.equal(template.versions.length, 2);
  const activeAfter = getActiveVersion(template);
  assert.equal(String(activeAfter._id), String(activeBefore._id));
  // The live template keeps the geometry that is currently issuing invoices.
  assert.equal(activeAfter.mapping.itemTable.rowHeight, 21);
  assert.equal(activeAfter.mapping.itemTable.columns.length, 5);

  const draft = template.versions.find(
    (entry) => String(entry._id) === transition.versionId,
  );
  assert.equal(draft.status, "configured");
  assert.equal(draft.mapping.itemTable.rowHeight, 19);
  assert.equal(draft.mapping.itemTable.columns[0].width, 250);
  assert.equal(draft.mapping.itemTable.columns[0].gapAfter, 12);
  assert.equal(draft.mapping.itemTable.columns[1].align, "right");
  assert.equal(String(findWorkingDraft(template)._id), transition.versionId);

  const resolution = await resolveActiveTemplate(shop._id);
  assert.equal(resolution.ok, true, resolution.reason);
  assert.equal(resolution.active.versionId, String(activeBefore._id));
});

test("a second update reuses the same working draft instead of creating another", async () => {
  const shop = await freshShop();
  const uploaded = await uploadVersion(shop);
  await configureAndActivate(shop, uploaded._id);

  const first = await transitionToEditableDraft({
    shopId: shop._id,
    incomingMapping: mappingPayload({ rowHeight: 19 }),
  });
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.duplicate, false);

  const second = await transitionToEditableDraft({
    shopId: shop._id,
    incomingMapping: mappingPayload({ rowHeight: 18 }),
  });
  assert.equal(second.ok, true, second.reason);
  assert.equal(second.duplicate, true);
  assert.equal(second.versionId, first.versionId);

  const template = await loadTemplate(shop);
  assert.equal(template.versions.length, 2);
  const draft = template.versions.find(
    (entry) => String(entry._id) === first.versionId,
  );
  assert.equal(draft.mapping.itemTable.rowHeight, 18);
  assert.equal(getActiveVersion(template).mapping.itemTable.rowHeight, 21);
});

test("save positions persists row height, widths, gaps, alignment and row settings", async () => {
  const shop = await freshShop();
  const uploaded = await uploadVersion(shop);
  await configureAndActivate(shop, uploaded._id);
  const activeId = getActiveVersion(await loadTemplate(shop))._id;

  const draft = await transitionToEditableDraft({
    shopId: shop._id,
    incomingMapping: mappingPayload(),
  });
  assert.equal(draft.ok, true, draft.reason);

  const saved = await saveMapping({
    shopId: shop._id,
    versionId: draft.versionId,
    rawMapping: mappingPayload({
      rowHeight: 19,
      table: { tableWidth: 470, maxRowsFirstPage: 12, originX: 52, originY: 600 },
      columns: [
        { id: "c1", field: "serial", label: "#", width: 30, gapAfter: 3, align: "center", fontSize: 8, maxLines: 1 },
        { id: "c2", field: "description", label: "Item", width: 210, gapAfter: 10, align: "left", fontSize: 6, paddingLeft: 4, paddingRight: 2, maxLines: 2 },
        { id: "c3", field: "lineAmount", label: "Amount", width: 80, gapAfter: 0, align: "right", enabled: false },
      ],
    }),
  });
  assert.equal(saved.ok, true, saved.reason);

  // Re-read from the database: nothing may be lost between request and storage.
  const template = await loadTemplate(shop);
  const stored = template.versions.find(
    (entry) => String(entry._id) === draft.versionId,
  );
  assert.equal(stored.mapping.itemTable.rowHeight, 19);
  assert.equal(stored.mapping.itemTable.maxRowsFirstPage, 12);
  assert.equal(stored.mapping.itemTable.tableWidth, 470);
  assert.equal(stored.mapping.itemTable.originX, 52);
  assert.equal(stored.mapping.itemTable.originY, 600);

  const [serial, description, amount] = stored.mapping.itemTable.columns;
  assert.equal(serial.width, 30);
  assert.equal(serial.gapAfter, 3);
  assert.equal(serial.align, "center");
  assert.equal(serial.fontSize, 8);
  assert.equal(description.width, 210);
  assert.equal(description.gapAfter, 10);
  assert.equal(description.align, "left");
  assert.equal(description.paddingLeft, 4);
  assert.equal(description.paddingRight, 2);
  assert.equal(description.maxLines, 2);
  assert.equal(amount.align, "right");
  assert.equal(amount.enabled, false);

  // The active version still issues invoices with its original settings.
  const active = template.versions.find(
    (entry) => String(entry._id) === String(activeId),
  );
  assert.equal(active.status, "active");
  assert.equal(active.mapping.itemTable.rowHeight, 21);
  assert.equal(active.mapping.itemTable.columns.length, 5);
});

test("the draft becomes the active template only after preview and activation", async () => {
  const shop = await freshShop();
  const uploaded = await uploadVersion(shop);
  await configureAndActivate(shop, uploaded._id);
  const oldActiveId = String(getActiveVersion(await loadTemplate(shop))._id);

  const transition = await transitionToEditableDraft({
    shopId: shop._id,
    incomingMapping: mappingPayload({
      rowHeight: 19,
      columns: [
        { id: "c1", field: "description", label: "Item", width: 250, gapAfter: 12, align: "left" },
        { id: "c2", field: "lineAmount", label: "Amount", width: 90, gapAfter: 0, align: "right" },
      ],
    }),
  });
  assert.equal(transition.ok, true, transition.reason);

  // An unreviewed draft cannot be activated.
  const refused = await activateVersion({
    shopId: shop._id,
    versionId: transition.versionId,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "preview_required");

  const shopDoc = await Shop.findById(shop._id).lean();
  const preview = await renderSampleInvoice({
    shopId: shop._id,
    versionId: transition.versionId,
    shop: shopDoc,
  });
  assert.equal(preview.ok, true, preview.reason);

  const activated = await activateVersion({
    shopId: shop._id,
    versionId: transition.versionId,
  });
  assert.equal(activated.ok, true, activated.reason);

  const template = await loadTemplate(shop);
  assert.equal(String(template.currentVersionId), transition.versionId);
  const oldVersion = template.versions.find(
    (entry) => String(entry._id) === oldActiveId,
  );
  assert.equal(oldVersion.status, "superseded");
  assert.equal(
    template.versions.find((entry) => String(entry._id) === transition.versionId)
      .mapping.itemTable.rowHeight,
    19,
  );

  const resolution = await resolveActiveTemplate(shop._id);
  assert.equal(resolution.ok, true, resolution.reason);
  assert.equal(resolution.active.versionId, transition.versionId);
});
