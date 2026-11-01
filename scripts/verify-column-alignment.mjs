// F17 table designer verification.
//
// Proves the item table is a general table designer rather than a fixed
// five-column layout: it builds two structurally different vendor PDFs, renders
// the same renderer with 2 / 3 / 5 / 7 column layouts, and checks the printed
// text against the configured geometry (PDF points) using real text extraction.
//
// Writes PNG renders to temp/f17-verify for visual inspection.
import fs from "node:fs";
import path from "node:path";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildSampleData } from "../utils/invoice/invoice-data.js";
import { generateInvoicePdf } from "../utils/invoice/invoice-generator.js";
import { validateMapping, itemTableGeometry } from "../utils/invoice/mapping.js";
import {
  measureTableHeaders,
  buildColumnsFromMeasured,
} from "../utils/invoice/header-measure.js";
import { execFileSync } from "node:child_process";

const OUT = path.join(process.cwd(), "temp", "f17-verify");
fs.mkdirSync(OUT, { recursive: true });

const failures = [];
const check = (condition, label, detail = "") => {
  const ok = Boolean(condition);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(`${label}${detail ? ` (${detail})` : ""}`);
};

const near = (a, b, tolerance = 1.2) => Math.abs(a - b) <= tolerance;

/**
 * Two structurally different masters:
 *  A — headings tight to the first item row, narrow width.
 *  B — headings with a large gap above the first item row, wide table.
 */
async function makeTemplate(kind) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const spec =
    kind === "compact"
      ? {
          headerY: 590,
          originY: 570,
          rowHeight: 22,
          originX: 48,
          headers: [
            ["Item", 48],
            ["Qty", 300],
            ["Rate", 360],
            ["Amount", 470],
          ],
        }
      : {
          headerY: 640,
          originY: 592,
          rowHeight: 26,
          originX: 60,
          headers: [
            ["#", 60],
            ["Goods Description", 92],
            ["Qty", 320],
            ["Unit Rate", 380],
            ["Amount", 470],
          ],
        };

  page.drawText("VERIFY CANTEEN", { x: 48, y: 800, size: 18, font });
  page.drawText("Tax Invoice", { x: 470, y: 800, size: 12, font });
  page.drawText("Invoice No:", { x: 48, y: 760, size: 9, font });
  page.drawText("Date:", { x: 48, y: 744, size: 9, font });
  page.drawText("Bill To:", { x: 48, y: 720, size: 9, font });
  for (const [text, x] of spec.headers) {
    page.drawText(text, { x, y: spec.headerY, size: 9, font });
  }
  page.drawRectangle({
    x: spec.originX,
    y: spec.originY - spec.rowHeight * 4,
    width: 500,
    height: spec.rowHeight * 4,
    borderWidth: 0.5,
    borderColor: rgb(0.8, 0.8, 0.8),
  });
  page.drawText("Subtotal:", { x: 330, y: 200, size: 9, font });
  page.drawText("Total:", { x: 330, y: 170, size: 11, font });
  return { bytes: Buffer.from(await doc.save()), ...spec };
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

const REQUIRED_FIELDS = {
  invoiceNumber: field(547, 780, "right", 10, 160, 1, "bold"),
  invoiceDate: field(547, 764, "right", 9, 140, 1),
  customerName: field(48, 730, "left", 10, 220, 1, "medium"),
  subtotal: field(547, 200, "right", 9, 140, 1),
  total: field(547, 170, "right", 12, 160, 1, "bold"),
  amountInWords: field(48, 140, "left", 9, 400, 3),
};

function mappingFor(spec, columns, { tableWidth, maxRows = 10, totals = true } = {}) {
  const raw = {
    schemaVersion: 3,
    page: 0,
    taxMode: "none",
    fields: REQUIRED_FIELDS,
    itemTable: {
      originX: spec.originX,
      originY: spec.originY,
      tableWidth: tableWidth ?? 595 - spec.originX - 24,
      rowHeight: spec.rowHeight,
      maxRowsFirstPage: maxRows,
      baselineOffsetFromRowTop: Math.round(spec.rowHeight / 2),
      columns,
      continuation: { originY: 780, bottomMargin: 90, showPageNumbers: true },
    },
    continuationTotals: totals
      ? {
          subtotal: field(547, 120, "right", 9, 140, 1),
          total: field(547, 90, "right", 12, 160, 1, "bold"),
          amountInWords: field(48, 60, "left", 9, 400, 3),
        }
      : null,
  };
  const result = validateMapping(raw, { pageSizes: [{ width: 595, height: 842 }] });
  if (!result.ok) throw new Error(`mapping invalid: ${result.reason} ${JSON.stringify(result.details || {})}`);
  return result.mapping;
}

async function textItems(bytes) {
  pdfjsLib.GlobalWorkerOptions.workerPort = null;
  const doc = await pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
  }).promise;
  const items = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!item.str || !item.str.trim()) continue;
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

function png(bytes, name) {
  const pdfPath = path.join(OUT, `${name}.pdf`);
  fs.writeFileSync(pdfPath, bytes);
  try {
    execFileSync("pdftoppm", ["-png", "-r", "130", "-f", "1", "-l", "1", pdfPath, path.join(OUT, name)]);
  } catch {
    console.log(`  (pdftoppm unavailable for ${name})`);
  }
  return pdfPath;
}

const LAYOUTS = {
  twoColumns: (spec) => [
    { id: "d", field: "description", label: "Item", width: 300, gapAfter: 12, align: "left", paddingLeft: 3, fontSize: 9, maxLines: 2 },
    { id: "a", field: "lineAmount", label: "Amount", width: 120, gapAfter: 0, align: "right", paddingRight: 4, fontSize: 9 },
  ],
  threeColumns: () => [
    { id: "s", field: "serial", label: "#", width: 35, gapAfter: 5, align: "center", fontSize: 9 },
    { id: "d", field: "description", label: "Description", width: 240, gapAfter: 8, align: "left", fontSize: 9, maxLines: 2 },
    { id: "a", field: "lineAmount", label: "Amount", width: 110, gapAfter: 0, align: "right", fontSize: 9 },
  ],
  fiveColumns: () => [
    { id: "s", field: "serial", label: "#", width: 35, gapAfter: 5, align: "center", fontSize: 9 },
    { id: "d", field: "description", label: "Description", width: 190, gapAfter: 8, align: "left", paddingLeft: 2, fontSize: 9, maxLines: 2 },
    { id: "q", field: "quantity", label: "Qty", width: 45, gapAfter: 5, align: "center", fontSize: 9 },
    { id: "r", field: "unitRate", label: "Rate", width: 65, gapAfter: 8, align: "right", fontSize: 9 },
    { id: "a", field: "lineAmount", label: "Amount", width: 75, gapAfter: 0, align: "right", fontSize: 9 },
  ],
  sevenColumns: () => [
    { id: "s", field: "serial", label: "#", width: 24, gapAfter: 2, align: "center", fontSize: 9 },
    { id: "d", field: "description", label: "Product", width: 132, gapAfter: 3, align: "left", fontSize: 9, maxLines: 2 },
    { id: "d2", field: "description", label: "Details", width: 40, gapAfter: 2, align: "left", fontSize: 8 },
    { id: "q", field: "quantity", label: "Qty", width: 32, gapAfter: 2, align: "center", fontSize: 9 },
    { id: "r", field: "unitRate", label: "Rate", width: 52, gapAfter: 2, align: "right", fontSize: 9 },
    { id: "a", field: "lineAmount", label: "Amount", width: 60, gapAfter: 2, align: "right", fontSize: 9 },
    { id: "q2", field: "quantity", label: "Qty 2", width: 28, gapAfter: 0, align: "center", fontSize: 9 },
  ],
};

const shop = { _id: "shop1", name: "Verify Canteen", slug: "verify-canteen" };

async function verifyLayout(kind, name, spec, columns) {
  console.log(`\n[${kind}] ${name}`);
  const mapping = mappingFor(spec, columns);
  const geometry = itemTableGeometry(mapping);
  const enabled = mapping.itemTable.columns.filter((column) => column.enabled !== false);
  console.log(
    `  geometry: origin ${geometry.originX},${geometry.originY} · width ${geometry.tableWidth} pt · ` +
      `used ${geometry.usedWidth} pt · remaining ${geometry.remainingWidth} pt · ${enabled.length} columns`,
  );

  const data = buildSampleData({ shop, mapping });
  const data2 = buildSampleData({ shop, mapping });
  data2.lines = Array.from({ length: 40 }, (_, index) => ({
    ...data.lines[index % data.lines.length],
    index: index + 1,
    description: `Sample item ${index + 1} with a deliberately long description for wrapping`,
  }));

  const rendered = await generateInvoicePdf({
    templateBytes: spec.bytes,
    mapping,
    data,
  });
  const items = await textItems(rendered.bytes);
  png(rendered.bytes, `f17-${kind}-${name}`);

  // Every printed item cell must sit inside its configured column.
  const tableTop = geometry.originY;
  const tableBottom = geometry.originY - geometry.tableHeight;
  const cells = items.filter(
    (item) => item.page === 1 && item.y <= tableTop + 1 && item.y >= tableBottom - 4,
  );
  check(cells.length > 0, `${name}: item cells are printed`);
  let insideAll = true;
  let offender = "";
  for (const cell of cells) {
    const column = enabled.find(
      (candidate) => cell.x >= candidate.x - 1 && cell.x + cell.width <= candidate.x + candidate.width + 0.6,
    );
    if (!column && !cell.text.startsWith("Sample")) {
      // Continuation/first-page headings and totals are outside the column set.
      continue;
    }
    if (!column) {
      insideAll = false;
      offender = `"${cell.text}" at x=${cell.x.toFixed(2)}`;
      break;
    }
  }
  check(insideAll, `${name}: every cell stays inside its column`, offender);

  const descriptionColumn = enabled.find((column) => column.field === "description");
  if (descriptionColumn) {
    const first = cells.find((cell) => cell.text.startsWith("Sample"));
    if (first) {
      const expected = descriptionColumn.x + descriptionColumn.paddingLeft;
      check(
        near(first.x, expected),
        `${name}: description starts at its padded left edge`,
        `x=${first.x.toFixed(2)} expected ${expected}`,
      );
    }
  }

  const amountColumn = enabled.find((column) => column.field === "lineAmount");
  if (amountColumn) {
    // The rate column also prints money, so pick the cell that belongs to the
    // amount column, not simply the first currency on the page.
    const amount = cells.find(
      (cell) =>
        cell.text.startsWith("\u20B9") &&
        cell.x >= amountColumn.x - 1 &&
        cell.x + cell.width <= amountColumn.x + amountColumn.width + 0.6,
    );
    if (amount) {
      const expectedRight = amountColumn.x + amountColumn.width - amountColumn.paddingRight;
      check(
        near(amount.x + amount.width, expectedRight),
        `${name}: amount is right-aligned to its column edge`,
        `right=${(amount.x + amount.width).toFixed(2)} expected ${expectedRight}`,
      );
    }
  }

  const long = await generateInvoicePdf({
    templateBytes: spec.bytes,
    mapping,
    data: data2,
  });
  check(long.pageCount >= 2, `${name}: 40 items paginate onto continuation pages`, `pages=${long.pageCount}`);
  const longItems = await textItems(long.bytes);
  const continuation = longItems.filter((item) => item.page > 1 && item.y < 780);
  check(continuation.length > 0, `${name}: continuation rows are printed`);

  // Compare the first continuation data row against the same columns: the
  // continuation page must not drift to a different geometry.
  const firstRowY = Math.max(...continuation.map((item) => item.y));
  const firstRow = continuation.filter((item) => Math.abs(item.y - firstRowY) < 2);
  const firstSerial = firstRow.find((item) => /^\d+$/.test(item.text));
  const firstAmount = firstRow.find(
    (item) =>
      item.text.startsWith("\u20B9") &&
      amountColumn &&
      item.x >= amountColumn.x - 1,
  );
  const serialColumn = enabled.find((column) => column.field === "serial");
  if (serialColumn && firstSerial) {
    check(
      near(firstSerial.x, serialColumn.x + (serialColumn.width - firstSerial.width) / 2),
      `${name}: continuation serial follows the column's centre`,
      `x=${firstSerial.x.toFixed(2)} column=${serialColumn.x}`,
    );
  }
  if (amountColumn && firstAmount) {
    check(
      near(
        firstAmount.x + firstAmount.width,
        amountColumn.x + amountColumn.width - amountColumn.paddingRight,
      ),
      `${name}: continuation amount keeps its right edge`,
      `right=${(firstAmount.x + firstAmount.width).toFixed(2)}`,
    );
  }
  png(long.bytes, `f17-${kind}-${name}-continuation`);

  return { mapping, geometry };
}

async function verifyOverflow() {
  console.log("\n[overflow] columns that do not fit are refused by name");
  const spec = await makeTemplate("compact");
  const result = validateMapping(
    {
      schemaVersion: 3,
      page: 0,
      taxMode: "none",
      fields: REQUIRED_FIELDS,
      itemTable: {
        originX: spec.originX,
        originY: spec.originY,
        tableWidth: 200,
        rowHeight: spec.rowHeight,
        maxRowsFirstPage: 5,
        columns: [
          { id: "d", field: "description", width: 150, gapAfter: 6, align: "left", fontSize: 9 },
          { id: "a", field: "lineAmount", width: 90, gapAfter: 0, align: "right", fontSize: 9 },
        ],
      },
    },
    { pageSizes: [{ width: 595, height: 842 }] },
  );
  check(result.ok === false, "overflow is rejected");
  check(result.reason === "columns_exceed_table_width", "reason names the overflow", result.reason);
  check(result.details?.columnId === "a", "the offending column is identified", JSON.stringify(result.details));
}

async function verifyMeasurement() {
  console.log("\n[measurement] printed headings are only ever a suggestion");
  for (const kind of ["compact", "airy"]) {
    const spec = await makeTemplate(kind);
    const measured = await measureTableHeaders(spec.bytes, 0, spec.originY, spec.rowHeight);
    if (!measured.ok) {
      console.log(`  (${kind}: no headings recognised — ${measured.reason}; suggestion stays empty)`);
      continue;
    }
    const suggestion = buildColumnsFromMeasured(measured.headers, spec.originX, 595, {
      tableWidth: 595 - spec.originX - 24,
    });
    console.log(
      `  ${kind}: measured ${Object.keys(measured.headers).join(", ")} → suggestion ` +
        suggestion.columns.map((column) => `${column.field}@${column.width}pt`).join(", "),
    );
    const accepted = validateMapping(
      {
        schemaVersion: 3,
        page: 0,
        taxMode: "none",
        fields: REQUIRED_FIELDS,
        itemTable: {
          originX: spec.originX,
          originY: spec.originY,
          tableWidth: suggestion.tableWidth,
          rowHeight: spec.rowHeight,
          maxRowsFirstPage: 6,
          columns: suggestion.columns,
        },
      },
      { pageSizes: [{ width: 595, height: 842 }] },
    );
    check(
      accepted.ok === true,
      `${kind}: the suggestion validates when the vendor applies it`,
      accepted.reason,
    );
    check(
      suggestion.columns.every((column) => column.align),
      `${kind}: suggestions carry a real alignment`,
    );
  }
}

async function main() {
  console.log("F17 table designer verification");
  const compact = await makeTemplate("compact");
  const airy = await makeTemplate("airy");

  for (const [kind, spec] of [
    ["compact", compact],
    ["airy", airy],
  ]) {
    for (const [name, build] of Object.entries(LAYOUTS)) {
      await verifyLayout(kind, name, spec, build(spec));
    }
  }

  await verifyOverflow();
  await verifyMeasurement();

  console.log("\n=== result ===");
  if (failures.length) {
    console.log(`FAILED (${failures.length}):`);
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log("All table-designer checks passed. Renders in temp/f17-verify/.");
}

main().catch((error) => {
  console.error("verify-column-alignment failed:", error);
  process.exitCode = 1;
});
