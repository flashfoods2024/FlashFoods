import { canonicalJson, hashJson } from "./canonical.js";
import { AMOUNT_WORDS_STYLES } from "./format.js";

// v3 adds a manual column builder: columns carry a stable `id` independent of
// their data field, a per-column `gapAfter`, explicit padding, an `enabled`
// flag that survives a save, and a table width that is authoritative for the
// whole layout. v1/v2 payloads are upgraded in memory on read/save; nothing in
// the database is rewritten except by a vendor saving their own draft.
export const MAPPING_SCHEMA_VERSION = 3;
export const ALIGNMENTS = ["left", "center", "right"];
export const FONT_ALIASES = ["regular", "medium", "bold"];

// Fields a template must map before activation.
export const REQUIRED_FIELDS = [
  "invoiceNumber",
  "invoiceDate",
  "customerName",
  "subtotal",
  "total",
  "amountInWords",
];

export const OPTIONAL_FIELDS = [
  "customerPhone",
  "customerEmail",
  "orderRef",
  "orderType",
  "pickupTime",
  "discount",
  "parcelCharge",
  "cgst",
  "sgst",
  "paymentReference",
  "sellerNote",
  "termsText",
  "sampleWatermark",
];

export const ALL_FIELDS = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS];

// Human labels used by validation messages and the vendor editor.
export const FIELD_LABELS = {
  invoiceNumber: "Invoice number",
  invoiceDate: "Invoice date",
  customerName: "Customer name",
  customerPhone: "Customer phone",
  customerEmail: "Customer email",
  orderRef: "Order reference",
  orderType: "Order type",
  pickupTime: "Pickup time",
  subtotal: "Subtotal",
  discount: "Discount",
  parcelCharge: "Parcel charge",
  cgst: "CGST",
  sgst: "SGST",
  total: "Final total",
  amountInWords: "Amount in words",
  paymentReference: "Payment reference",
  sellerNote: "Seller note",
  termsText: "Terms",
  sampleWatermark: "Sample watermark",
  description: "Item description",
  quantity: "Quantity",
  unitRate: "Unit rate",
  lineAmount: "Line amount",
  serial: "Serial number",
};

// The complete set of item-table data sources the snapshot + renderer support
// (`COLUMN_VALUES` in invoice-generator.js). A column's data field must be one
// of these; nothing else is invented or faked.
export const COLUMN_FIELDS = [
  "serial",
  "description",
  "quantity",
  "unitRate",
  "lineAmount",
];

export const COLUMN_FIELD_LABELS = {
  serial: "Serial number",
  description: "Item description",
  quantity: "Quantity",
  unitRate: "Unit rate",
  lineAmount: "Line amount",
};

export const MIN_COLUMN_WIDTH = 10;
export const MAX_COLUMN_GAP = 200;
export const MAX_COLUMNS = 24;
const MAX_COLUMN_PADDING = 20;

const PAGE_MARGIN = 24;

/**
 * Horizontal space a field may actually use, in the direction its text grows
 * from the anchor. A right-aligned value grows leftwards, a left-aligned value
 * rightwards, and a centred value both ways. No box can leave the page, so a
 * configured width is always bounded by this room.
 */
export function availableRoom(align, x, pageWidth) {
  const leftRoom = Math.max(10, x - PAGE_MARGIN);
  const rightRoom = Math.max(10, pageWidth - x - PAGE_MARGIN);
  if (align === "right") return leftRoom;
  if (align === "center") return Math.max(10, Math.min(leftRoom, rightRoom) * 2);
  return rightRoom;
}

/** How many text lines of `fontSize` fit inside one item row. */
export function rowLineCapacity(rowHeight, fontSize) {
  const lineHeight = Math.max(1, Number(fontSize) * 1.2);
  return Math.max(1, Math.floor((Number(rowHeight) + 0.001) / lineHeight));
}

function round3(value) {
  return Number(Number(value).toFixed(3));
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeAlign(value) {
  return ALIGNMENTS.includes(value) ? value : "left";
}

function normalizeFont(value) {
  return FONT_ALIASES.includes(value) ? value : "regular";
}

function normalizeField(raw, pageSize) {
  if (!raw || typeof raw !== "object") return null;
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) return null;
  if (raw.x < 0 || raw.y < 0) return null;
  if (raw.x > pageSize.width + 0.01 || raw.y > pageSize.height + 0.01) {
    return null;
  }

  const fontSize = Number(raw.fontSize);
  if (!isFiniteNumber(fontSize) || fontSize < 6 || fontSize > 24) return null;

  const maxWidth = Number(raw.maxWidth);
  if (!isFiniteNumber(maxWidth) || maxWidth < 10 || maxWidth > pageSize.width) {
    return null;
  }

  const maxLines = Number.isFinite(Number(raw.maxLines))
    ? Math.max(1, Math.min(5, Math.round(Number(raw.maxLines))))
    : 1;

  const align = normalizeAlign(raw.align);

  return {
    x: round3(raw.x),
    y: round3(raw.y),
    align,
    fontSize: round3(fontSize),
    font: normalizeFont(raw.font),
    maxWidth: round3(
      Math.min(maxWidth, availableRoom(align, raw.x, pageSize.width)),
    ),
    maxLines,
    lineHeight: isFiniteNumber(Number(raw.lineHeight))
      ? round3(Math.max(fontSize, Math.min(40, Number(raw.lineHeight))))
      : round3(fontSize * 1.25),
    truncate: raw.truncate === true,
    // Optional, only meaningful for amountInWords: lets the vendor declare how
    // the template prints the currency suffix. Omitted means "auto-detect" and
    // is kept out of the stored object so unchanged mappings keep their hash.
    ...(AMOUNT_WORDS_STYLES.includes(raw.wordsStyle)
      ? { wordsStyle: raw.wordsStyle }
      : {}),
  };
}

/**
 * Validate one vendor-configured column. Returns { ok, column } or
 * { ok:false, reason, details } so the editor can name the exact control.
 *
 * Legacy shapes are accepted: `key` is read when `field` is absent, `alignment`
 * when `align` is absent, and a missing `gapAfter` falls back to the gap the old
 * layout already had (passed in as `legacyGap`), so upgrading never moves a
 * column.
 */
function normalizeColumn(raw, { rowHeight, index, legacyGap }) {
  const where = `column ${index + 1}`;
  if (!raw || typeof raw !== "object") {
    return { ok: false, reason: "invalid_column", details: { index, message: where } };
  }

  const field = raw.field || raw.key;
  if (!COLUMN_FIELDS.includes(field)) {
    return {
      ok: false,
      reason: "invalid_column_field",
      details: { index, column: where, field: field ?? null },
    };
  }

  const width = Number(raw.width);
  if (!isFiniteNumber(width) || width < MIN_COLUMN_WIDTH) {
    return {
      ok: false,
      reason: "invalid_column_width",
      details: { index, column: where, field, width: raw.width ?? null },
    };
  }

  const fontSize = Number(raw.fontSize ?? 9);
  if (!isFiniteNumber(fontSize) || fontSize < 6 || fontSize > 24) {
    return {
      ok: false,
      reason: "invalid_column_font_size",
      details: { index, column: where, field },
    };
  }

  let gapAfter = Number(raw.gapAfter);
  if (raw.gapAfter === undefined || raw.gapAfter === null || !isFiniteNumber(gapAfter)) {
    gapAfter = Number.isFinite(Number(legacyGap)) ? Math.max(0, Number(legacyGap)) : 0;
  }
  if (!isFiniteNumber(gapAfter) || gapAfter < 0) {
    return {
      ok: false,
      reason: "invalid_column_gap",
      details: { index, column: where, field },
    };
  }

  const align = normalizeAlign(raw.align || raw.alignment);
  // Absent padding means the legacy layout had none; defaulting to an inset
  // would shift every existing column by 2 pt when the mapping is upgraded.
  const padding = (value) =>
    isFiniteNumber(Number(value))
      ? round3(Math.max(0, Math.min(MAX_COLUMN_PADDING, Number(value))))
      : 0;

  const capacity = rowLineCapacity(rowHeight, fontSize);
  const maxLines = Number.isFinite(Number(raw.maxLines))
    ? Math.max(1, Math.min(3, capacity, Math.round(Number(raw.maxLines))))
    : 1;

  const label = String(raw.label ?? raw.name ?? "").trim() || COLUMN_FIELD_LABELS[field];
  const id = String(raw.id ?? "").trim();

  return {
    ok: true,
    column: {
      id,
      field,
      label: label.slice(0, 40),
      width: round3(width),
      gapAfter: round3(Math.min(gapAfter, MAX_COLUMN_GAP)),
      align,
      paddingLeft: padding(raw.paddingLeft ?? raw.leftPadding),
      paddingRight: padding(raw.paddingRight ?? raw.rightPadding),
      fontSize: round3(fontSize),
      font: normalizeFont(raw.font),
      maxLines,
      // Long descriptions wrap and then ellipsize; every other column fails
      // closed with the exact column name when its value cannot fit.
      truncate: raw.truncate === true || field === "description",
      enabled: raw.enabled !== false,
      x: 0, // materialised by layoutColumns()
    },
  };
}

/**
 * The one authoritative horizontal layout. Column 1 starts at the table's left
 * edge; every later column starts after the previous width plus its gap. The
 * final column contributes no trailing gap to the used width, so a vendor can
 * deliberately leave unused space inside the table.
 */
export function layoutColumns({ originX, tableWidth, columns }) {
  const enabled = columns.filter((column) => column.enabled !== false);
  let cursor = originX;
  let usedWidth = 0;

  for (let i = 0; i < enabled.length; i += 1) {
    const column = enabled[i];
    column.x = round3(cursor);
    cursor = round3(cursor + column.width);
    usedWidth = round3(usedWidth + column.width);
    if (i < enabled.length - 1) {
      cursor = round3(cursor + column.gapAfter);
      usedWidth = round3(usedWidth + column.gapAfter);
    }
  }

  const remainingWidth = round3(tableWidth - usedWidth);
  const overflowColumn =
    remainingWidth < -0.001
      ? enabled.find(
          (column) => column.x + column.width > originX + tableWidth + 0.001,
        ) || enabled[enabled.length - 1]
      : null;

  return {
    usedWidth,
    remainingWidth,
    overflow: remainingWidth < -0.001,
    overflowColumn,
    columns: enabled.map((column) => ({ ...column })),
  };
}

function normalizeTax(raw) {
  const mode = raw?.taxMode === "inclusive_breakdown" ? "inclusive_breakdown" : "none";
  const cgstRateBp = Number.isFinite(Number(raw?.cgstRateBp))
    ? Math.max(0, Math.min(5000, Math.round(Number(raw.cgstRateBp))))
    : 0;
  const sgstRateBp = Number.isFinite(Number(raw?.sgstRateBp))
    ? Math.max(0, Math.min(5000, Math.round(Number(raw.sgstRateBp))))
    : 0;
  if (mode === "inclusive_breakdown" && cgstRateBp + sgstRateBp === 0) {
    return null;
  }
  return { taxMode: mode, cgstRateBp, sgstRateBp };
}

/**
 * Validate and normalize a vendor-submitted mapping. Coordinates are PDF user
 * space points relative to the mapped page. Returns { ok, mapping } or
 * { ok:false, reason, details }.
 *
 * The item table is valid with zero columns while the vendor is still building
 * it; activation (not saving) is what requires at least one column.
 */
export function validateMapping(raw, { pageSizes = [], page = 0 } = {}) {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "invalid_mapping" };

  const pageIndex = Number.isInteger(Number(raw.page)) ? Number(raw.page) : page;
  const pageSize = pageSizes[pageIndex];
  if (!pageSize) return { ok: false, reason: "invalid_page" };

  const tax = normalizeTax(raw);
  if (!tax) return { ok: false, reason: "invalid_tax_config" };

  const fields = {};
  const rawFields = raw.fields && typeof raw.fields === "object" ? raw.fields : {};
  for (const key of ALL_FIELDS) {
    if (!rawFields[key]) continue;
    const normalized = normalizeField(rawFields[key], pageSize);
    if (!normalized) return { ok: false, reason: `invalid_field:${key}` };
    fields[key] = normalized;
  }
  for (const key of REQUIRED_FIELDS) {
    if (!fields[key]) return { ok: false, reason: `missing_field:${key}` };
  }

  const tableRaw = raw.itemTable;
  if (!tableRaw || typeof tableRaw !== "object") {
    return { ok: false, reason: "missing_item_table" };
  }
  if (!isFiniteNumber(tableRaw.originX) || !isFiniteNumber(tableRaw.originY)) {
    return { ok: false, reason: "invalid_item_table" };
  }
  if (
    tableRaw.originX < 0 ||
    tableRaw.originY < 0 ||
    tableRaw.originX > pageSize.width ||
    tableRaw.originY > pageSize.height
  ) {
    return { ok: false, reason: "invalid_item_table" };
  }

  const rowHeight = Number(tableRaw.rowHeight);
  if (!isFiniteNumber(rowHeight) || rowHeight < 8 || rowHeight > 60) {
    return { ok: false, reason: "invalid_row_height" };
  }

  const maxRowsFirstPage = Number(tableRaw.maxRowsFirstPage);
  if (
    !Number.isInteger(maxRowsFirstPage) ||
    maxRowsFirstPage < 1 ||
    maxRowsFirstPage > 40
  ) {
    return { ok: false, reason: "invalid_max_rows" };
  }

  const baselineOffset = Number.isFinite(Number(tableRaw.baselineOffsetFromRowTop))
    ? Number(tableRaw.baselineOffsetFromRowTop)
    : Math.round(Number(fields.description?.fontSize || 9) * 1.2);
  if (baselineOffset < 1 || baselineOffset > rowHeight + 4) {
    return { ok: false, reason: "invalid_baseline_offset" };
  }

  // Table width is authoritative. Legacy payloads always stored a value, but a
  // hand-written one may not; derive a sensible default from the page and the
  // widest configured column so an upgrade can never invent an overflow.
  const rawColumns = Array.isArray(tableRaw.columns) ? tableRaw.columns : [];
  if (rawColumns.length > MAX_COLUMNS) {
    return { ok: false, reason: "too_many_columns", details: { count: rawColumns.length } };
  }
  // Legacy mappings stored a separate order integer; respect it once so an
  // upgrade does not reorder the vendor's columns.
  const orderedRawColumns = rawColumns
    .map((column, index) => ({ column, index }))
    .sort((a, b) => {
      const aOrder = Number.isInteger(a.column?.order) ? a.column.order : a.index;
      const bOrder = Number.isInteger(b.column?.order) ? b.column.order : b.index;
      return aOrder - bOrder || a.index - b.index;
    })
    .map((entry) => entry.column);

  const legacyColumnGap = isFiniteNumber(Number(tableRaw.columnGap))
    ? Math.max(0, Number(tableRaw.columnGap))
    : 0;

  // Percentage widths were stored as a share of the table. Resolve them before
  // deriving gaps, otherwise the gap is measured against the raw percentage and
  // the upgraded layout shifts.
  const resolveWidthUnit = (column, width) =>
    column?.widthUnit === "%" && isFiniteNumber(Number(column?.width))
      ? { ...column, width: round3((width * Number(column.width)) / 100) }
      : column;

  let tableWidth = Number(tableRaw.tableWidth);
  if (!isFiniteNumber(tableWidth) || tableWidth < MIN_COLUMN_WIDTH) {
    const rightmost = orderedRawColumns.reduce((max, column) => {
      const x = Number(column?.x);
      const width = Number(column?.width);
      return Number.isFinite(x) && Number.isFinite(width) ? Math.max(max, x + width) : max;
    }, tableRaw.originX);
    tableWidth = Math.max(
      MIN_COLUMN_WIDTH,
      rightmost - tableRaw.originX,
      pageSize.width - tableRaw.originX - PAGE_MARGIN,
    );
  }
  tableWidth = round3(tableWidth);
  const resolvedRawColumns = orderedRawColumns.map((column) =>
    resolveWidthUnit(column, tableWidth),
  );
  if (tableRaw.originX + tableWidth > pageSize.width + 0.01) {
    return {
      ok: false,
      reason: "table_exceeds_page",
      details: {
        originX: round3(tableRaw.originX),
        tableWidth,
        pageWidth: pageSize.width,
        maxWidth: round3(pageSize.width - tableRaw.originX),
      },
    };
  }

  const columns = [];
  const seenIds = new Set();
  // Ids stored explicitly anywhere in the payload reserve their name first, so
  // a generated id can never collide with one that appears later.
  const reservedIds = new Set(
    resolvedRawColumns
      .map((column) => String(column?.id ?? "").trim())
      .filter(Boolean),
  );
  for (let index = 0; index < resolvedRawColumns.length; index += 1) {
    const previous = resolvedRawColumns[index - 1];
    const current = resolvedRawColumns[index];
    // Reproduce the gap a legacy layout already had between these two columns.
    // Without this an upgrade would collapse every gap to zero and shift text.
    const legacyGap =
      isFiniteNumber(Number(previous?.x)) &&
      isFiniteNumber(Number(previous?.width)) &&
      isFiniteNumber(Number(current?.x))
        ? Math.max(0, Number(current.x) - (Number(previous.x) + Number(previous.width)))
        : legacyColumnGap;

    const normalized = normalizeColumn(current, {
      rowHeight,
      index,
      legacyGap,
    });
    if (!normalized.ok) return normalized;

    const column = normalized.column;
    if (!column.id) {
      // Older payloads carried no ids. Generate one that cannot collide with an
      // id that was stored explicitly by the editor.
      let candidate = `c${index + 1}`;
      let suffix = 2;
      while (seenIds.has(candidate) || reservedIds.has(candidate)) {
        candidate = `c${index + 1}-${suffix}`;
        suffix += 1;
      }
      column.id = candidate;
      reservedIds.add(candidate);
    }
    if (seenIds.has(column.id)) {
      return {
        ok: false,
        reason: "duplicate_column_id",
        details: { index, column: `column ${index + 1}`, id: column.id },
      };
    }
    seenIds.add(column.id);
    if (column.enabled && column.width > tableWidth + 0.001) {
      return {
        ok: false,
        reason: "columns_exceed_table_width",
        details: {
          index,
          columnId: column.id,
          columnLabel: column.label,
          usedWidth: round3(column.width),
          tableWidth,
          overflow: round3(column.width - tableWidth),
        },
      };
    }
    columns.push(column);
  }

  const layout = layoutColumns({
    originX: tableRaw.originX,
    tableWidth,
    columns,
  });
  if (layout.overflow) {
    return {
      ok: false,
      reason: "columns_exceed_table_width",
      details: {
        columnId: layout.overflowColumn?.id,
        columnLabel: layout.overflowColumn?.label,
        usedWidth: layout.usedWidth,
        tableWidth,
        overflow: round3(Math.abs(layout.remainingWidth)),
      },
    };
  }

  const continuationRaw =
    tableRaw.continuation && typeof tableRaw.continuation === "object"
      ? tableRaw.continuation
      : {};
  const continuation = {
    originY: isFiniteNumber(Number(continuationRaw.originY))
      ? round3(Math.min(pageSize.height, Math.max(0, Number(continuationRaw.originY))))
      : round3(pageSize.height - 96),
    bottomMargin: isFiniteNumber(Number(continuationRaw.bottomMargin))
      ? round3(Math.max(24, Math.min(200, Number(continuationRaw.bottomMargin))))
      : 60,
    showPageNumbers: continuationRaw.showPageNumbers !== false,
  };

  let continuationTotals = null;
  if (raw.continuationTotals && typeof raw.continuationTotals === "object") {
    const totals = {};
    for (const key of ["subtotal", "discount", "parcelCharge", "cgst", "sgst", "total", "amountInWords"]) {
      const entry = raw.continuationTotals[key];
      if (!entry) continue;
      const normalized = normalizeField(entry, pageSize);
      if (!normalized) return { ok: false, reason: `invalid_continuation_totals:${key}` };
      totals[key] = normalized;
    }
    if (Object.keys(totals).length) continuationTotals = totals;
  }

  const constantsRaw = raw.constants && typeof raw.constants === "object" ? raw.constants : {};
  const clip = (value) => String(value || "").slice(0, 300);

  const mapping = {
    schemaVersion: MAPPING_SCHEMA_VERSION,
    page: pageIndex,
    ...tax,
    constants: {
      sellerNote: clip(constantsRaw.sellerNote),
      termsText: clip(constantsRaw.termsText),
    },
    fields,
    itemTable: {
      originX: round3(tableRaw.originX),
      originY: round3(tableRaw.originY),
      tableWidth,
      rowHeight: round3(rowHeight),
      maxRowsFirstPage,
      baselineOffsetFromRowTop: round3(baselineOffset),
      // Disabled columns are kept in the array (hidden from the layout) so the
      // vendor can re-enable them after reloading.
      columns,
      continuation,
    },
    continuationTotals,
  };

  return { ok: true, mapping };
}

/**
 * Enabled columns in display order, with the materialised geometry the renderer
 * uses. Shared by the editor preview and the PDF renderer so both compute the
 * same numbers from the same code path.
 */
export function itemTableGeometry(mapping) {
  const table = mapping?.itemTable;
  if (!table) return null;
  const layout = layoutColumns({
    originX: Number(table.originX) || 0,
    tableWidth: Number(table.tableWidth) || 0,
    columns: (table.columns || []).map((column) => ({ ...column })),
  });
  return {
    ...layout,
    originX: round3(Number(table.originX) || 0),
    originY: round3(Number(table.originY) || 0),
    tableWidth: round3(Number(table.tableWidth) || 0),
    tableHeight: round3((Number(table.rowHeight) || 0) * (Number(table.maxRowsFirstPage) || 0)),
    rightEdge: round3((Number(table.originX) || 0) + (Number(table.tableWidth) || 0)),
  };
}

export function mappingHash(mapping) {
  return hashJson(mapping);
}

export function mappingJson(mapping) {
  return canonicalJson(mapping);
}
