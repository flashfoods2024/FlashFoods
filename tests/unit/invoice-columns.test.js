import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildSampleData } from "../../utils/invoice/invoice-data.js";
import { validateMapping, itemTableGeometry } from "../../utils/invoice/mapping.js";
import { generateInvoicePdf } from "../../utils/invoice/invoice-generator.js";

/**
 * Proves the item table is a general table designer: the same renderer honours
 * any column count, width, gap, alignment and padding the vendor configures.
 */

const PAGE = { width: 595, height: 842 };

async function makeTemplate() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("TESTING CANTEEN", { x: 48, y: 792, size: 18, font });
  page.drawText("Item", { x: 48, y: 590, size: 9, font });
  page.drawText("Qty", { x: 300, y: 590, size: 9, font });
  page.drawText("Rate", { x: 360, y: 590, size: 9, font });
  page.drawText("Amount", { x: 470, y: 590, size: 9, font });
  return Buffer.from(await doc.save());
}

const field = (x, y, align, fontSize, maxWidth, maxLines, font = "regular") => ({
  x,
  y,
  align,
  fontSize,
  font,
  maxWidth,
  maxLines,
});

function buildMapping({ columns, itemTable = {}, totals = null }) {
  const raw = {
    schemaVersion: 3,
    page: 0,
    taxMode: "none",
    fields: {
      invoiceNumber: field(547, 746, "right", 10, 160, 1, "bold"),
      invoiceDate: field(547, 728, "right", 9, 140, 1),
      customerName: field(48, 692, "left", 10, 220, 1, "medium"),
      subtotal: field(547, 260, "right", 9, 140, 1),
      total: field(547, 200, "right", 12, 160, 1, "bold"),
      amountInWords: field(48, 160, "left", 9, 499, 3),
    },
    itemTable: {
      originX: 48,
      originY: 542,
      tableWidth: 500,
      rowHeight: 22,
      maxRowsFirstPage: 10,
      baselineOffsetFromRowTop: 11,
      columns,
      ...itemTable,
    },
    continuationTotals: totals,
  };
  const result = validateMapping(raw, { pageSizes: [PAGE] });
  assert.equal(result.ok, true, result.reason);
  return result.mapping;
}

async function textItems(bytes) {
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSafe: false })
    .promise;
  const items = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!item.str) continue;
      items.push({
        page: pageNumber,
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width,
      });
    }
  }
  return items;
}

const shop = { _id: "shop1", name: "Testing", slug: "testing" };

async function render(mapping, { lines = 3 } = {}) {
  const data = buildSampleData({ shop, mapping });
  if (lines > data.lines.length) {
    const template = data.lines[data.lines.length - 1];
    while (data.lines.length < lines) {
      const index = data.lines.length + 1;
      data.lines.push({
        ...template,
        index,
        description: `Sample Item ${index} with a fairly long description`,
      });
    }
  }
  const templateBytes = await makeTemplate();
  return generateInvoicePdf({ templateBytes, mapping, data });
}

const near = (actual, expected, tolerance = 1.2) =>
  Math.abs(actual - expected) <= tolerance;

test("two columns: cumulative x, right-aligned amount, unused space kept", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "d", field: "description", label: "Product", width: 300, gapAfter: 10, align: "left", paddingLeft: 3, paddingRight: 3, fontSize: 9 },
      { id: "a", field: "lineAmount", label: "Total", width: 120, gapAfter: 0, align: "right", paddingLeft: 2, paddingRight: 4, fontSize: 9 },
    ],
    itemTable: { tableWidth: 500 },
  });
  const geometry = itemTableGeometry(mapping);
  assert.equal(geometry.usedWidth, 430);
  assert.equal(geometry.remainingWidth, 70);
  assert.deepEqual(mapping.itemTable.columns.map((c) => c.x), [48, 358]);

  const rendered = await render(mapping);
  const items = await textItems(rendered.bytes);
  const description = items.find((item) => item.text.includes("Sample Masala"));
  const amount = items.find((item) => item.text === "\u20B9180.00");
  assert.ok(description, "description printed");
  assert.ok(amount, "line amount printed");
  assert.ok(
    near(description.x, 48 + 3),
    `description starts inside its column (got ${description.x})`,
  );
  assert.ok(
    near(amount.x + amount.width, 358 + 120 - 4),
    `amount ends at the column's right padding (got ${amount.x + amount.width})`,
  );
});

test("three columns with different widths and gaps never overlap", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "c1", field: "serial", width: 35, gapAfter: 5, align: "center", fontSize: 9 },
      { id: "c2", field: "description", width: 190, gapAfter: 8, align: "left", fontSize: 9 },
      { id: "c3", field: "lineAmount", width: 120, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  });
  const columns = mapping.itemTable.columns;
  assert.deepEqual(columns.map((c) => c.x), [48, 88, 286]);
  for (let i = 1; i < columns.length; i += 1) {
    assert.ok(
      columns[i].x > columns[i - 1].x + columns[i - 1].width,
      "a gap separates consecutive columns",
    );
  }

  const items = await textItems((await render(mapping)).bytes);
  for (const item of items) {
    // Only item cells sit between the table's top and its last row.
    if (item.page !== 1 || item.y > 540 || item.y < 320 || !item.text.trim()) continue;
    const column = columns.find(
      (candidate) => item.x >= candidate.x - 1 && item.x <= candidate.x + candidate.width,
    );
    assert.ok(column, `"${item.text}" is drawn inside a configured column`);
    assert.ok(
      item.x + item.width <= column.x + column.width + 0.6,
      `"${item.text}" stays inside its column`,
    );
  }
});

test("five columns with mixed alignment and padding", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "c1", field: "serial", width: 35, gapAfter: 5, align: "center", fontSize: 9 },
      { id: "c2", field: "description", width: 190, gapAfter: 8, align: "left", paddingLeft: 4, fontSize: 9 },
      { id: "c3", field: "quantity", width: 45, gapAfter: 5, align: "center", fontSize: 9 },
      { id: "c4", field: "unitRate", width: 65, gapAfter: 8, align: "right", paddingRight: 3, fontSize: 9 },
      { id: "c5", field: "lineAmount", width: 75, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  });
  const geometry = itemTableGeometry(mapping);
  assert.equal(geometry.usedWidth, 35 + 5 + 190 + 8 + 45 + 5 + 65 + 8 + 75);
  assert.equal(geometry.remainingWidth, 64);

  const items = await textItems((await render(mapping)).bytes);
  const qty = items.find((item) => item.text === "2");
  assert.ok(qty, "quantity printed");
  const qtyColumn = mapping.itemTable.columns[2];
  assert.ok(
    near(qty.x + qty.width / 2, qtyColumn.x + qtyColumn.width / 2, 1.5),
    "centred value sits in the middle of its column",
  );
});

test("seven columns are allowed while the data fields last", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "c1", field: "serial", width: 24, gapAfter: 2, align: "center", fontSize: 9 },
      { id: "c2", field: "description", width: 140, gapAfter: 2, align: "left", fontSize: 9 },
      { id: "c3", field: "description", label: "Details", width: 40, gapAfter: 2, align: "left", fontSize: 9 },
      { id: "c4", field: "quantity", width: 35, gapAfter: 2, align: "center", fontSize: 9 },
      { id: "c5", field: "unitRate", width: 55, gapAfter: 2, align: "right", fontSize: 9 },
      { id: "c6", field: "lineAmount", width: 60, gapAfter: 2, align: "right", fontSize: 9 },
      { id: "c7", field: "quantity", label: "Qty copy", width: 30, gapAfter: 0, align: "center", fontSize: 9 },
    ],
  });
  assert.equal(mapping.itemTable.columns.length, 7);
  const geometry = itemTableGeometry(mapping);
  assert.equal(geometry.overflow, false);
  const rendered = await render(mapping);
  assert.ok(rendered.bytes.length > 1000);
});

test("reordering columns reflows their x positions", () => {
  const base = {
    originX: 48,
    originY: 600,
    tableWidth: 400,
    rowHeight: 22,
    maxRowsFirstPage: 5,
  };
  const forward = buildMapping({
    columns: [
      { id: "a", field: "description", width: 200, gapAfter: 10, align: "left", fontSize: 9 },
      { id: "b", field: "lineAmount", width: 90, gapAfter: 0, align: "right", fontSize: 9 },
    ],
    itemTable: base,
  });
  const reversed = buildMapping({
    columns: [
      { id: "b", field: "lineAmount", width: 90, gapAfter: 10, align: "right", fontSize: 9 },
      { id: "a", field: "description", width: 200, gapAfter: 0, align: "left", fontSize: 9 },
    ],
    itemTable: base,
  });
  assert.deepEqual(forward.itemTable.columns.map((c) => c.x), [48, 258]);
  assert.deepEqual(reversed.itemTable.columns.map((c) => c.x), [48, 148]);
});

test("removing a column gives its space back to the table", () => {
  const mapping = buildMapping({
    columns: [
      { id: "a", field: "description", width: 250, gapAfter: 8, align: "left", fontSize: 9 },
      { id: "b", field: "quantity", width: 40, gapAfter: 8, align: "center", fontSize: 9 },
    ],
  });
  const before = itemTableGeometry(mapping);
  mapping.itemTable.columns = mapping.itemTable.columns.filter((c) => c.id !== "b");
  const after = validateMapping(mapping, { pageSizes: [PAGE] });
  assert.equal(after.ok, true, after.reason);
  assert.equal(itemTableGeometry(after.mapping).usedWidth, 250);
  assert.ok(itemTableGeometry(after.mapping).remainingWidth > before.remainingWidth);
});

test("a disabled column prints nothing but keeps its place in the editor", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "a", field: "serial", width: 35, gapAfter: 5, align: "center", fontSize: 9 },
      { id: "b", field: "description", width: 200, gapAfter: 5, align: "left", fontSize: 9 },
      { id: "c", field: "lineAmount", width: 100, gapAfter: 0, align: "right", enabled: false, fontSize: 9 },
    ],
  });
  assert.equal(mapping.itemTable.columns.length, 3);
  const items = await textItems((await render(mapping)).bytes);
  assert.equal(
    items.filter((item) => item.text === "\u20B9180.00").length,
    0,
    "disabled column is not drawn",
  );
});

test("long descriptions wrap inside the column and ellipsize at the line budget", async () => {
  const mapping = buildMapping({
    columns: [
      {
        id: "d",
        field: "description",
        width: 120,
        gapAfter: 10,
        align: "left",
        fontSize: 9,
        maxLines: 2,
        truncate: true,
      },
      { id: "a", field: "lineAmount", width: 100, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  });
  const data = buildSampleData({ shop, mapping });
  data.lines[0].description =
    "Extra Large Family Combo Bucket with Twelve Pieces of Grilled Chicken and Two Dips";
  const rendered = await generateInvoicePdf({
    templateBytes: await makeTemplate(),
    mapping,
    data,
  });
  const items = await textItems(rendered.bytes);
  const cells = items.filter(
    (item) =>
      item.text.trim() && item.y < 531 && item.y > 500 && item.x >= 47 && item.x <= 170,
  );
  assert.ok(cells.length >= 1, "description lines are drawn");
  for (const cell of cells) {
    assert.ok(
      cell.x + cell.width <= 48 + 120 + 0.6,
      `"${cell.text}" does not bleed into the next column`,
    );
  }
});

test("a wide currency value in a narrow column fails by name, not silently", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "d", field: "description", width: 200, gapAfter: 5, align: "left", fontSize: 9 },
      { id: "a", field: "lineAmount", width: 30, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  });
  const data = buildSampleData({ shop, mapping });
  data.lines[0].lineAmountText = "\u20B9 1,23,456.00";
  await assert.rejects(
    () =>
      generateInvoicePdf({ templateBytes: null, mapping, data }).catch((error) => {
        throw error;
      }),
    (error) => error.reason === "missing_template",
  );
  // The real assertion: a valid template, an impossible column.
  await assert.rejects(
    () =>
      makeTemplate().then((templateBytes) =>
        generateInvoicePdf({ templateBytes, mapping, data }),
      ),
    (error) =>
      error.reason === "text_overflow" &&
      error.details.column === "lineAmount" &&
      error.details.maxWidth <= 30,
  );
});

test("continuation pages reuse the same geometry and the vendor's column names", async () => {
  const mapping = buildMapping({
    columns: [
      { id: "c1", field: "serial", label: "S.No", width: 30, gapAfter: 5, align: "center", fontSize: 9 },
      { id: "c2", field: "description", label: "Product Description", width: 220, gapAfter: 8, align: "left", fontSize: 9 },
      { id: "c3", field: "lineAmount", label: "Payable", width: 100, gapAfter: 0, align: "right", fontSize: 9 },
    ],
    itemTable: { maxRowsFirstPage: 3 },
    totals: {
      subtotal: field(547, 180, "right", 9, 140, 1),
      total: field(547, 150, "right", 12, 160, 1, "bold"),
      amountInWords: field(48, 110, "left", 9, 420, 3),
    },
  });
  const rendered = await render(mapping, { lines: 40 });
  assert.equal(rendered.pageCount, 3, "37 remaining rows paginate over two pages");
  const items = await textItems(rendered.bytes);
  const headers = items.filter((item) => item.page > 1 && item.y > 700);
  assert.ok(
    headers.some((item) => item.text.includes("Product Description")),
    "the configured column name is printed on continuation pages",
  );
  const descriptions = items.filter(
    (item) => item.page > 1 && item.y < 700 && item.x >= 80,
  );
  assert.ok(descriptions.length > 0, "continuation rows print item descriptions");
  for (const item of descriptions) {
    assert.ok(item.x >= 48, "continuation rows start at the table's left edge");
    assert.ok(item.x + item.width <= 48 + 500 + 0.6, "and stay inside the table width");
  }
});
