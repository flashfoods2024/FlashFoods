import test from "node:test";
import assert from "node:assert/strict";
import {
  validateMapping,
  mappingHash,
  itemTableGeometry,
  REQUIRED_FIELDS,
} from "../../utils/invoice/mapping.js";

const pageSizes = [{ width: 595, height: 842 }];

function baseMapping() {
  const fields = {
    invoiceNumber: { x: 500, y: 700, align: "right", fontSize: 10, font: "bold", maxWidth: 150, maxLines: 1 },
    invoiceDate: { x: 500, y: 680, align: "right", fontSize: 9, font: "regular", maxWidth: 150, maxLines: 1 },
    customerName: { x: 48, y: 640, align: "left", fontSize: 10, font: "medium", maxWidth: 220, maxLines: 1 },
    subtotal: { x: 500, y: 300, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
    total: { x: 500, y: 270, align: "right", fontSize: 12, font: "bold", maxWidth: 160, maxLines: 1 },
    amountInWords: { x: 48, y: 200, align: "left", fontSize: 9, font: "regular", maxWidth: 400, maxLines: 3 },
  };
  return {
    schemaVersion: 1,
    page: 0,
    taxMode: "none",
    cgstRateBp: 0,
    sgstRateBp: 0,
    constants: { sellerNote: "", termsText: "" },
    fields,
    itemTable: {
      originX: 48,
      originY: 560,
      rowHeight: 16,
      maxRowsFirstPage: 8,
      baselineOffsetFromRowTop: 11,
      columns: [
        { key: "description", x: 48, width: 260, align: "left", fontSize: 9, maxLines: 2 },
        { key: "quantity", x: 308, width: 48, align: "center", fontSize: 9, maxLines: 1 },
        { key: "unitRate", x: 356, width: 72, align: "right", fontSize: 9, maxLines: 1 },
        { key: "lineAmount", x: 428, width: 90, align: "right", fontSize: 9, maxLines: 1 },
      ],
    },
    continuationTotals: null,
  };
}

test("valid mapping is normalized and keeps PDF coordinates", () => {
  const result = validateMapping(baseMapping(), { pageSizes });
  assert.equal(result.ok, true);
  assert.equal(result.mapping.page, 0);
  assert.equal(result.mapping.fields.total.x, 500);
  assert.equal(result.mapping.itemTable.columns.length, 4);
  for (const key of REQUIRED_FIELDS) {
    assert.ok(result.mapping.fields[key], `missing ${key}`);
  }
});

test("missing required field is rejected", () => {
  const raw = baseMapping();
  delete raw.fields.total;
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "missing_field:total");
});

test("out-of-page coordinates and bad font sizes are rejected", () => {
  const raw = baseMapping();
  raw.fields.customerName.x = 900;
  assert.equal(validateMapping(raw, { pageSizes }).reason, "invalid_field:customerName");

  const raw2 = baseMapping();
  raw2.fields.total.fontSize = 40;
  assert.equal(validateMapping(raw2, { pageSizes }).reason, "invalid_field:total");

  const raw3 = baseMapping();
  raw3.itemTable.rowHeight = 2;
  assert.equal(validateMapping(raw3, { pageSizes }).reason, "invalid_row_height");
});

test("the vendor decides how many columns the table has", () => {
  // The old schema required description/quantity/unitRate/lineAmount, so a
  // two-column table could never be saved. Any count is valid now.
  const raw = baseMapping();
  raw.itemTable.columns = [
    { key: "description", x: 48, width: 400, align: "left", fontSize: 9, maxLines: 2 },
    { key: "lineAmount", x: 456, width: 91, align: "right", fontSize: 9, maxLines: 1 },
  ];
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.field),
    ["description", "lineAmount"],
  );
});

test("an empty table is a legal configuration while the vendor builds it", () => {
  const raw = baseMapping();
  raw.itemTable.columns = [];
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.mapping.itemTable.columns.length, 0);
  const geometry = itemTableGeometry(result.mapping);
  assert.equal(geometry.usedWidth, 0);
  assert.equal(geometry.remainingWidth, result.mapping.itemTable.tableWidth);
});

test("viewport-style or NaN coordinates are rejected", () => {
  const raw = baseMapping();
  raw.fields.invoiceDate.x = Number.NaN;
  assert.equal(validateMapping(raw, { pageSizes }).reason, "invalid_field:invoiceDate");
});

test("mapping hash is stable regardless of key order", () => {
  const first = validateMapping(baseMapping(), { pageSizes }).mapping;
  const reordered = JSON.parse(JSON.stringify(first));
  const shuffled = Object.fromEntries(Object.entries(reordered).reverse());
  assert.equal(mappingHash(first), mappingHash(shuffled));
});

test("columns are laid out cumulatively from the table's left edge", () => {
  const raw = baseMapping();
  raw.itemTable = {
    originX: 60,
    originY: 600,
    tableWidth: 300,
    rowHeight: 22,
    maxRowsFirstPage: 8,
    columns: [
      { field: "serial", label: "No", width: 30, gapAfter: 4, align: "center", fontSize: 9 },
      { field: "description", width: 150, gapAfter: 6, align: "left", fontSize: 9 },
      { field: "lineAmount", width: 70, gapAfter: 40, align: "right", fontSize: 9 },
    ],
  };
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  const columns = result.mapping.itemTable.columns;
  assert.deepEqual(columns.map((column) => column.x), [60, 94, 250]);

  const geometry = itemTableGeometry(result.mapping);
  // 30+4 + 150+6 + 70 = 260; the trailing gap of the last column is ignored.
  assert.equal(geometry.usedWidth, 260);
  assert.equal(geometry.remainingWidth, 40);
  assert.equal(geometry.overflow, false);
  assert.equal(geometry.rightEdge, 360);
});

test("overflow names the column that does not fit and is never rescaled", () => {
  const raw = baseMapping();
  raw.itemTable = {
    originX: 48,
    originY: 600,
    tableWidth: 200,
    rowHeight: 22,
    maxRowsFirstPage: 8,
    columns: [
      { id: "a", field: "description", width: 150, gapAfter: 4, align: "left", fontSize: 9 },
      { id: "b", field: "lineAmount", width: 80, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  };
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "columns_exceed_table_width");
  assert.equal(result.details.columnId, "b");
  assert.equal(result.details.tableWidth, 200);
  assert.equal(result.details.usedWidth, 234);
  assert.equal(result.details.overflow, 34);
});

test("a narrow column is rejected instead of silently widened", () => {
  const raw = baseMapping();
  raw.itemTable.columns = [
    { field: "description", width: 9, align: "left", fontSize: 9 },
  ];
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_column_width");
});

test("a disabled column is kept, excluded from geometry, and can return", () => {
  const raw = baseMapping();
  raw.itemTable = {
    originX: 48,
    originY: 600,
    tableWidth: 400,
    rowHeight: 22,
    maxRowsFirstPage: 8,
    columns: [
      { id: "a", field: "description", width: 250, gapAfter: 6, align: "left", fontSize: 9 },
      { id: "b", field: "quantity", width: 44, gapAfter: 0, enabled: false, align: "center", fontSize: 9 },
      { id: "c", field: "lineAmount", width: 90, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  };
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  const columns = result.mapping.itemTable.columns;
  assert.equal(columns.length, 3, "the disabled column survives the save");
  assert.equal(columns[1].enabled, false);
  assert.equal(columns[2].x, 304, "enabled columns close the gap");
  assert.equal(itemTableGeometry(result.mapping).usedWidth, 346);
});

test("column ids are stable and independent of the data field", () => {
  const raw = baseMapping();
  raw.itemTable = {
    originX: 48,
    originY: 600,
    tableWidth: 400,
    rowHeight: 22,
    maxRowsFirstPage: 8,
    columns: [
      { id: "left", field: "description", label: "Product", width: 200, gapAfter: 4, align: "left", fontSize: 9 },
      { id: "right", field: "lineAmount", width: 90, gapAfter: 0, align: "right", fontSize: 9 },
      { id: "right2", field: "lineAmount", label: "Tax", width: 60, gapAfter: 0, align: "right", fontSize: 9 },
    ],
  };
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.id),
    ["left", "right", "right2"],
  );
  // The same data field may legitimately appear twice.
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.field),
    ["description", "lineAmount", "lineAmount"],
  );
});

test("legacy columns keep their exact positions and gaps on upgrade", () => {
  // v1 stored x positions and a global columnGap; upgrading must reproduce the
  // same layout rather than collapsing the gaps to zero.
  const raw = baseMapping();
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.x),
    [48, 308, 356, 428],
  );
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.gapAfter),
    [0, 0, 0, 0],
  );
  assert.equal(result.mapping.schemaVersion, 3);
});

test("percentage widths are resolved against the table width", () => {
  const raw = baseMapping();
  raw.itemTable = {
    originX: 48,
    originY: 600,
    tableWidth: 400,
    rowHeight: 22,
    maxRowsFirstPage: 8,
    columns: [
      { key: "description", x: 48, width: 50, widthUnit: "%", align: "left", fontSize: 9 },
      { key: "lineAmount", x: 248, width: 50, widthUnit: "%", align: "right", fontSize: 9 },
    ],
  };
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.width),
    [200, 200],
  );
  assert.deepEqual(
    result.mapping.itemTable.columns.map((column) => column.x),
    [48, 248],
  );
});

test("F16 measured columns are accepted even without an align field", () => {
  const raw = baseMapping();
  raw.itemTable = {
    originX: 48,
    originY: 600,
    tableWidth: 500,
    rowHeight: 22,
    maxRowsFirstPage: 8,
    columns: [
      {
        key: "description",
        label: "Goods Description",
        width: 240,
        alignment: "left",
        leftPadding: 3,
        rightPadding: 3,
        fontSize: 9,
      },
      { key: "lineAmount", width: 90, alignment: "right", fontSize: 9 },
    ],
  };
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true, result.reason);
  const [first, second] = result.mapping.itemTable.columns;
  assert.equal(first.align, "left");
  assert.equal(first.paddingLeft, 3);
  assert.equal(second.align, "right");
});

test("unknown data fields are refused instead of printing blanks", () => {
  const raw = baseMapping();
  raw.itemTable.columns = [{ field: "foodType", width: 60, align: "left", fontSize: 9 }];
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_column_field");
});

test("tax mode requires explicit rates", () => {
  const raw = baseMapping();
  raw.taxMode = "inclusive_breakdown";
  assert.equal(validateMapping(raw, { pageSizes }).reason, "invalid_tax_config");

  raw.cgstRateBp = 250;
  raw.sgstRateBp = 250;
  const result = validateMapping(raw, { pageSizes });
  assert.equal(result.ok, true);
  assert.equal(result.mapping.taxMode, "inclusive_breakdown");
});
