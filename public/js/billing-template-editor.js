import * as pdfjsLib from "/vendor/pdfjs/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";

const FIELD_LABELS = {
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
};

// The complete set of item-column data sources the invoice snapshot and the
// renderer support. A column chooses one of these; nothing is invented.
const COLUMN_FIELDS = [
  { value: "serial", label: "Serial number", align: "center", width: 35, maxLines: 1, truncate: false },
  { value: "description", label: "Item description", align: "left", width: 190, maxLines: 2, truncate: true },
  { value: "quantity", label: "Quantity", align: "center", width: 45, maxLines: 1, truncate: false },
  { value: "unitRate", label: "Unit rate", align: "right", width: 65, maxLines: 1, truncate: false },
  { value: "lineAmount", label: "Line amount", align: "right", width: 75, maxLines: 1, truncate: false },
];
const COLUMN_FIELD_MAP = new Map(COLUMN_FIELDS.map((entry) => [entry.value, entry]));
const MIN_COLUMN_WIDTH = 10;
const MAX_GAP = 200;
const HANDLE_HIT_PX = 9;

const configEl = document.getElementById("billing-config");
if (configEl) {
  init(JSON.parse(configEl.textContent));
}

function init(config) {
  const canvas = document.getElementById("billing-canvas");
  const overlay = document.getElementById("billing-overlay");
  const handlesCanvas = document.getElementById("billing-handles");
  const rulerCanvas = document.getElementById("billing-ruler");
  const modeEl = document.getElementById("billing-mode");
  const feedback = document.getElementById("billing-feedback");
  const fieldList = document.getElementById("billing-field-list");
  const tableInfo = document.getElementById("billing-table-info");
  const columnList = document.getElementById("billing-column-config-list");
  const columnsEmpty = document.getElementById("billing-columns-empty");
  const columnWarning = document.getElementById("billing-column-warning");
  const tableWidthText = document.getElementById("billing-table-width-text");
  const tableWidthUsed = document.getElementById("billing-table-width-used");
  const tableWidthBar = document.getElementById("billing-table-width-bar");

  const state = {
    page: 0,
    scale: 1,
    viewport: null,
    pdfPage: null,
    mode: null,
    mapping: config.mapping || null,
    selectedField: null,
    errorField: null,
    errorColumnId: null,
    showGuides: true,
    drag: null,
    savedWidths: {},
  };

  // The version every write targets. The server renders `editorMode`:
  //   "active-readonly" — the page shows only "Update Template"; no write is
  //                        possible until the vendor creates a draft.
  //   "draft"           — this page IS the working draft, so every save, sample
  //                        and activation must target this exact version.
  // `draftVersionId` starts as the rendered draft and is refreshed from every
  // response, so a version id can never drift back to the old active template.
  let draftVersionId =
    config.editorMode === "draft" && config.versionId ? config.versionId : null;

  // Adopt the server's canonical mapping and keep both ids in sync. Used by
  // every write path that persists a mapping.
  function adoptSavedVersion(payload) {
    if (payload?.versionId) {
      draftVersionId = payload.versionId;
      config.versionId = payload.versionId;
    }
    config.mappingFrozen = false;
    if (payload?.mapping) {
      state.mapping = payload.mapping;
      normalizeTableForEditor();
      state.savedWidths = Object.fromEntries(
        (state.mapping.itemTable?.columns || []).map((column) => [column.id, column.width]),
      );
      renderColumnList();
      renderFieldList();
    }
  }

  const setFeedback = (text, kind) => {
    if (!feedback) return;
    feedback.hidden = false;
    feedback.className = `billing-status billing-status--${kind || "ok"}`;
    feedback.textContent = text;
  };

  const pageSize = () => config.pageSizes[state.page] || { width: 595, height: 842 };
  const num = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const round3 = (value) => Math.round(value * 1000) / 1000;

  // Controls are conditional (the Activate button disappears once the version
  // is frozen), so binding must never assume an element exists.
  function bind(id, type, handler) {
    const el = document.getElementById(id);
    if (el) el.addEventListener(type, handler);
    return el;
  }

  // -------------------------------------------------------------------------
  // Mapping basics
  // -------------------------------------------------------------------------
  function ensureMappingDefaults() {
    if (!state.mapping) {
      state.mapping = {
        schemaVersion: 3,
        page: 0,
        taxMode: "none",
        cgstRateBp: 0,
        sgstRateBp: 0,
        constants: { sellerNote: "", termsText: "" },
        fields: {},
        itemTable: null,
        continuationTotals: null,
      };
    }
    if (!state.mapping.fields) state.mapping.fields = {};
    return state.mapping;
  }

  const table = () => state.mapping?.itemTable || null;

  /**
   * Bring a stored item table into the editor's v3 shape. Legacy mappings kept
   * the data field in `key`, alignment in `alignment`, and the gap only as a
   * distance between two stored x positions; each is recovered here so opening
   * an old template never moves a column.
   */
  function normalizeTableForEditor() {
    const itemTable = table();
    if (!itemTable) return null;

    const { width: pageWidth } = pageSize();
    const rawColumns = Array.isArray(itemTable.columns) ? [...itemTable.columns] : [];
    rawColumns.sort((a, b) => {
      const aOrder = Number.isInteger(a?.order) ? a.order : null;
      const bOrder = Number.isInteger(b?.order) ? b.order : null;
      if (aOrder === null || bOrder === null) return 0;
      return aOrder - bOrder;
    });

    const legacyGap = Number.isFinite(Number(itemTable.columnGap))
      ? Math.max(0, Number(itemTable.columnGap))
      : 0;

    itemTable.columns = rawColumns.map((column, index) => {
      const field = COLUMN_FIELD_MAP.has(column.field)
        ? column.field
        : COLUMN_FIELD_MAP.has(column.key)
          ? column.key
          : "description";
      const definition = COLUMN_FIELD_MAP.get(field);
      const next = rawColumns[index + 1];
      const derivedGap =
        Number.isFinite(Number(column.x)) &&
        Number.isFinite(Number(column.width)) &&
        Number.isFinite(Number(next?.x))
          ? Math.max(0, Number(next.x) - (Number(column.x) + Number(column.width)))
          : legacyGap;

      return {
        id: String(column.id || `c${index + 1}`),
        field,
        label: String(column.label ?? "").trim() || definition.label,
        width: Math.max(MIN_COLUMN_WIDTH, num(column.width, definition.width)),
        gapAfter: Number.isFinite(Number(column.gapAfter))
          ? Math.max(0, Number(column.gapAfter))
          : derivedGap,
        align: ["left", "center", "right"].includes(column.align)
          ? column.align
          : ["left", "center", "right"].includes(column.alignment)
            ? column.alignment
            : definition.align,
        // Legacy columns had no padding; keep 0 so upgrading never shifts text.
        paddingLeft: Number.isFinite(Number(column.paddingLeft))
          ? Number(column.paddingLeft)
          : Number.isFinite(Number(column.leftPadding))
            ? Number(column.leftPadding)
            : 0,
        paddingRight: Number.isFinite(Number(column.paddingRight))
          ? Number(column.paddingRight)
          : Number.isFinite(Number(column.rightPadding))
            ? Number(column.rightPadding)
            : 0,
        enabled: column.enabled !== false,
        fontSize: Math.min(24, Math.max(6, num(column.fontSize, 9))),
        maxLines: Math.min(3, Math.max(1, num(column.maxLines, definition.maxLines))),
        truncate: column.truncate === true || definition.truncate,
        x: num(column.x, itemTable.originX),
      };
    });

    // One authoritative width. A legacy table that never stored one (or stored
    // one narrower than its own columns) is widened to cover them, so opening
    // an old template cannot invent an overflow the vendor never configured.
    const rightmost = itemTable.columns.reduce(
      (max, column) => Math.max(max, num(column.x, 0) + num(column.width, 0)),
      0,
    );
    const storedWidth = Number(itemTable.tableWidth);
    itemTable.tableWidth = round3(
      Math.max(
        MIN_COLUMN_WIDTH,
        Number.isFinite(storedWidth) && storedWidth >= MIN_COLUMN_WIDTH
          ? storedWidth
          : pageWidth - num(itemTable.originX) - 24,
        rightmost - num(itemTable.originX),
      ),
    );

    itemTable.originX = round3(num(itemTable.originX, 48));
    itemTable.originY = round3(num(itemTable.originY, pageSize().height - 300));
    itemTable.rowHeight = Math.min(60, Math.max(8, num(itemTable.rowHeight, 22)));
    itemTable.maxRowsFirstPage = Math.min(
      40,
      Math.max(1, Math.round(num(itemTable.maxRowsFirstPage, 10))),
    );
    itemTable.baselineOffsetFromRowTop = Math.min(
      itemTable.rowHeight,
      Math.max(1, num(itemTable.baselineOffsetFromRowTop, 11)),
    );
    return itemTable;
  }

  // -------------------------------------------------------------------------
  // Geometry — the single source of truth for the editor and the preview
  // -------------------------------------------------------------------------
  function enabledColumns(itemTable = table()) {
    return (itemTable?.columns || []).filter((column) => column.enabled !== false);
  }

  /**
   * Column 1 starts at the table's left edge; each later column starts after the
   * previous width plus its gap. The last column contributes no trailing gap, so
   * unused space is deliberate and reported rather than filled.
   */
  function computeLayout() {
    const itemTable = table();
    if (!itemTable) return null;
    const columns = enabledColumns(itemTable);
    let cursor = num(itemTable.originX);
    let used = 0;
    const items = [];

    columns.forEach((column, index) => {
      const width = Math.max(MIN_COLUMN_WIDTH, num(column.width, MIN_COLUMN_WIDTH));
      const item = { column, index, x: round3(cursor), width };
      items.push(item);
      cursor = round3(cursor + width);
      used = round3(used + width);
      if (index < columns.length - 1) {
        cursor = round3(cursor + num(column.gapAfter));
        used = round3(used + num(column.gapAfter));
      }
    });

    const originX = num(itemTable.originX);
    const tableWidth = num(itemTable.tableWidth);
    const remaining = round3(tableWidth - used);
    const overflowing =
      remaining < -0.001
        ? items.find((item) => item.x + item.width > originX + tableWidth + 0.001) ||
          items[items.length - 1] ||
          null
        : null;

    return {
      items,
      used,
      remaining,
      overflow: remaining < -0.001,
      overflowColumn: overflowing?.column || null,
      originX,
      originY: num(itemTable.originY),
      tableWidth,
      rightEdge: round3(originX + tableWidth),
      rowHeight: num(itemTable.rowHeight),
      rows: num(itemTable.maxRowsFirstPage),
      tableHeight: round3(num(itemTable.rowHeight) * num(itemTable.maxRowsFirstPage)),
    };
  }

  /** Write the derived x positions back onto the columns (server re-derives). */
  function materializeColumns() {
    const layout = computeLayout();
    if (!layout) return;
    for (const item of layout.items) item.column.x = item.x;
  }

  function fittingTableWidth(totalWidth) {
    const { width: pageWidth } = pageSize();
    return round3(
      Math.max(MIN_COLUMN_WIDTH, Math.min(totalWidth, pageWidth - num(table()?.originX) - 12)),
    );
  }

  // -------------------------------------------------------------------------
  // Pixel <-> PDF conversion
  // -------------------------------------------------------------------------
  function pixelsToPdf(event) {
    const rect = canvas.getBoundingClientRect();
    const cssX = event.clientX - rect.left;
    const cssY = event.clientY - rect.top;
    const viewport = state.viewport;
    const vx = (cssX / rect.width) * viewport.width;
    const vy = (cssY / rect.height) * viewport.height;
    const [px, py] = viewport.convertToPdfPoint(vx, vy);
    return { x: Number(px.toFixed(3)), y: Number(py.toFixed(3)) };
  }

  function pdfToOverlay(point) {
    const viewport = state.viewport;
    const [vx, vy] = viewport.convertToViewportPoint(point.x, point.y);
    const rect = canvas.getBoundingClientRect();
    return { x: (vx / viewport.width) * rect.width, y: (vy / viewport.height) * rect.height };
  }

  /** Pointer X in PDF points, measured against the rendered canvas. */
  function pointerToPdfX(clientX) {
    const rect = canvas.getBoundingClientRect();
    return round3(((clientX - rect.left) / rect.width) * pageSize().width);
  }

  // -------------------------------------------------------------------------
  // Overlay: placed text fields + table guides
  // -------------------------------------------------------------------------
  function drawOverlay() {
    const ctx = overlay.getContext("2d");
    const rect = canvas.getBoundingClientRect();
    overlay.width = Math.max(1, Math.round(rect.width * window.devicePixelRatio));
    overlay.height = Math.max(1, Math.round(rect.height * window.devicePixelRatio));
    ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const mapping = state.mapping;
    if (!mapping) return;

    ctx.font = "11px sans-serif";
    ctx.textBaseline = "alphabetic";

    for (const [key, field] of Object.entries(mapping.fields || {})) {
      const point = pdfToOverlay({ x: field.x, y: field.y });
      const selected = key === state.selectedField;
      ctx.strokeStyle = "rgba(255,107,0,1)";
      ctx.fillStyle = "rgba(255,107,0,0.9)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(point.x - 4, point.y);
      ctx.lineTo(point.x + 4, point.y);
      ctx.stroke();
      ctx.fillText(FIELD_LABELS[key] || key, point.x + 6, point.y - 3);

      // Show the configured text box so the vendor can see the Max width and
      // the lines a wrapped value may use.
      if (selected && state.viewport) {
        const boxWidth = (field.maxWidth / state.viewport.width) * rect.width;
        const lineHeight = (field.lineHeight / state.viewport.height) * rect.height;
        const boxX =
          field.align === "right"
            ? point.x - boxWidth
            : field.align === "center"
              ? point.x - boxWidth / 2
              : point.x;
        ctx.strokeStyle = "rgba(255,107,0,0.45)";
        ctx.strokeRect(
          boxX,
          point.y - lineHeight * 0.85,
          boxWidth,
          Math.max(lineHeight * field.maxLines, 4),
        );
      }
    }

    if (state.showGuides && table() && state.viewport) {
      drawTableGuides(ctx, rect);
    }
    drawRuler();
    drawHandles();
  }

  /**
   * Clean, thin guides only — no text on the PDF, so nothing can cover the
   * vendor's printed headings. Column names live in the editor panel and in the
   * ruler strip above the page.
   */
  function drawTableGuides(ctx, rect) {
    const layout = computeLayout();
    if (!layout) return;
    const top = pdfToOverlay({ x: layout.originX, y: layout.originY });
    const bottomY = top.y + (layout.tableHeight / state.viewport.height) * rect.height;
    const scaleX = rect.width / pageSize().width;
    const left = (layout.originX / pageSize().width) * rect.width;
    const right = (layout.rightEdge / pageSize().width) * rect.width;

    // Table area
    ctx.save();
    ctx.strokeStyle = "rgba(34,197,94,0.95)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.strokeRect(left, top.y, Math.max(2, right - left), Math.max(2, bottomY - top.y));

    // Unused space inside the table
    if (layout.remaining > 0.01) {
      const usedRight =
        ((layout.originX + layout.used) / pageSize().width) * rect.width;
      ctx.fillStyle = "rgba(59,130,246,0.10)";
      ctx.fillRect(usedRight, top.y, right - usedRight, bottomY - top.y);
      ctx.strokeStyle = "rgba(59,130,246,0.55)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(usedRight, top.y);
      ctx.lineTo(usedRight, bottomY);
      ctx.stroke();
    }

    // Column boundaries: the gap strip is drawn between two columns so the
    // vendor can see the spacing they configured.
    for (const item of layout.items) {
      const startPx = (item.x / pageSize().width) * rect.width;
      const endPx = ((item.x + item.width) / pageSize().width) * rect.width;
      ctx.strokeStyle = "rgba(59,130,246,0.85)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      for (const x of [startPx, endPx]) {
        ctx.beginPath();
        ctx.moveTo(x, top.y);
        ctx.lineTo(x, bottomY);
        ctx.stroke();
      }
      if (num(item.column.gapAfter) > 0.01) {
        const gapEnd = ((item.x + item.width + item.column.gapAfter) / pageSize().width) * rect.width;
        ctx.fillStyle = "rgba(249,115,22,0.18)";
        ctx.fillRect(endPx, top.y, Math.max(1, gapEnd - endPx), bottomY - top.y);
        ctx.strokeStyle = "rgba(249,115,22,0.8)";
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(gapEnd, top.y);
        ctx.lineTo(gapEnd, bottomY);
        ctx.stroke();
      }
    }

    // Table right boundary is the hard limit columns may not cross.
    ctx.strokeStyle = layout.overflow ? "rgba(220,38,38,0.95)" : "rgba(34,197,94,0.95)";
    ctx.setLineDash([]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(right, top.y);
    ctx.lineTo(right, bottomY);
    ctx.stroke();
    ctx.restore();
  }

  /** Drag handles, drawn outside the PDF content but aligned to the same scale. */
  function drawHandles() {
    if (!handlesCanvas) return;
    const rect = canvas.getBoundingClientRect();
    handlesCanvas.width = Math.max(1, Math.round(rect.width * window.devicePixelRatio));
    handlesCanvas.height = Math.max(1, Math.round(rect.height * window.devicePixelRatio));
    const ctx = handlesCanvas.getContext("2d");
    ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const layout = computeLayout();
    if (!layout || !state.showGuides || !state.viewport) return;
    const top = pdfToOverlay({ x: layout.originX, y: layout.originY });
    const bottomY = top.y + (layout.tableHeight / state.viewport.height) * rect.height;

    const grip = (x, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x - 4, top.y - 4, 8, 16);
      ctx.fillRect(x - 4, bottomY - 12, 8, 16);
    };

    for (const item of layout.items) {
      const edge = ((item.x + item.width) / pageSize().width) * rect.width;
      grip(edge, "rgba(37,99,235,0.95)");
    }
    grip((layout.rightEdge / pageSize().width) * rect.width, "rgba(22,163,74,0.95)");
  }

  /**
   * Labels live in their own strip above the page image, aligned to the same
   * x-scale. That is what keeps them off the printed headings.
   */
  function drawRuler() {
    if (!rulerCanvas) return;
    const rect = canvas.getBoundingClientRect();
    rulerCanvas.width = Math.max(1, Math.round(rect.width * window.devicePixelRatio));
    rulerCanvas.height = Math.max(1, Math.round(20 * window.devicePixelRatio));
    const ctx = rulerCanvas.getContext("2d");
    ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
    ctx.clearRect(0, 0, rect.width, 20);
    ctx.font = "10px sans-serif";
    ctx.textBaseline = "middle";

    const layout = computeLayout();
    if (!layout) return;

    layout.items.forEach((item, index) => {
      const startPx = (item.x / pageSize().width) * rect.width;
      const endPx = ((item.x + item.width) / pageSize().width) * rect.width;
      const center = (startPx + endPx) / 2;
      ctx.fillStyle = "rgba(37,99,235,0.10)";
      ctx.fillRect(startPx + 1, 2, Math.max(2, endPx - startPx - 2), 16);
      ctx.fillStyle = "#1d4ed8";
      const text = String(index + 1);
      const width = ctx.measureText(text).width;
      if (endPx - startPx > width + 6) {
        ctx.fillText(text, center - width / 2, 10);
      }
    });

    if (layout.remaining > 0.01) {
      const usedRight = ((layout.originX + layout.used) / pageSize().width) * rect.width;
      const right = (layout.rightEdge / pageSize().width) * rect.width;
      ctx.fillStyle = "#6b7280";
      const label = `unused ${Math.round(layout.remaining)} pt`;
      if (right - usedRight > 60) ctx.fillText(label, usedRight + 4, 10);
    }
  }

  // -------------------------------------------------------------------------
  // Table + column panel
  // -------------------------------------------------------------------------
  function renderTablePanel() {
    const layout = computeLayout();
    const itemTable = table();

    if (tableInfo) {
      tableInfo.textContent = itemTable && layout
        ? `Table at X ${layout.originX} · Y ${layout.originY} · ${layout.tableWidth} pt wide · ${layout.tableHeight} pt tall · ${layout.rows} rows of ${layout.rowHeight} pt`
        : "No item table placed.";
    }

    const setText = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = value;
    };
    setText("billing-table-x", itemTable ? `${layout.originX} pt` : "—");
    setText("billing-table-y", itemTable ? `${layout.originY} pt` : "—");
    setText("billing-table-right", itemTable ? `${layout.rightEdge} pt` : "—");
    setText("billing-table-height", itemTable ? `${layout.tableHeight} pt` : "—");

    const widthInput = document.getElementById("billing-table-width");
    if (widthInput && itemTable && document.activeElement !== widthInput) {
      widthInput.value = layout.tableWidth;
    }
    const rowsInput = document.getElementById("billing-maxrows");
    if (rowsInput && itemTable && document.activeElement !== rowsInput) {
      rowsInput.value = layout.rows;
    }
    const rowHeightInput = document.getElementById("billing-rowheight");
    if (rowHeightInput && itemTable && document.activeElement !== rowHeightInput) {
      rowHeightInput.value = layout.rowHeight;
    }

    const suggestButton = document.getElementById("billing-suggest-columns");
    if (suggestButton) suggestButton.disabled = !itemTable;

    if (tableWidthText) {
      if (!itemTable) {
        tableWidthText.textContent = "Place the table to see its width.";
        tableWidthText.classList.remove("is-error");
      } else if (layout.overflow) {
        tableWidthText.textContent = `Table width: ${layout.tableWidth} pt | Used: ${layout.used} pt | Overflow: ${Math.abs(layout.remaining)} pt`;
        tableWidthText.classList.add("is-error");
      } else {
        tableWidthText.textContent = `Table width: ${layout.tableWidth} pt | Used: ${layout.used} pt | Remaining: ${layout.remaining} pt`;
        tableWidthText.classList.remove("is-error");
      }
    }
    if (tableWidthUsed && itemTable) {
      const ratio = layout.tableWidth > 0 ? layout.used / layout.tableWidth : 0;
      tableWidthUsed.style.width = `${Math.min(100, Math.max(0, ratio * 100))}%`;
      if (tableWidthBar) {
        tableWidthBar.classList.toggle("is-overflow", layout.overflow);
      }
    }

    if (columnWarning) {
      const warnings = [];
      if (itemTable && !enabledColumns(itemTable).length) {
        warnings.push("No columns added yet. Add a column to print item rows.");
      }
      if (layout?.overflow) {
        warnings.push(
          `Columns overflow the table by ${Math.abs(layout.remaining)} pt. Reduce a width or gap before saving.`,
        );
      }
      const narrowDescription = enabledColumns(itemTable).find(
        (column) => column.field === "description" && column.width < 60,
      );
      if (narrowDescription) {
        warnings.push(
          `"${narrowDescription.label}" is only ${narrowDescription.width} pt wide — long item names will be cut off.`,
        );
      }
      columnWarning.textContent = warnings.join(" ");
      columnWarning.hidden = warnings.length === 0;
    }
  }

  function newColumn() {
    const itemTable = table();
    const layout = computeLayout();
    const enabled = enabledColumns(itemTable);
    const usedField = new Set(enabled.map((column) => column.field));
    const definition =
      COLUMN_FIELDS.find((entry) => !usedField.has(entry.value)) || COLUMN_FIELDS[1];
    const remaining = layout ? Math.max(0, layout.remaining) : definition.width;
    const width = Math.max(MIN_COLUMN_WIDTH, Math.min(definition.width, remaining || definition.width));
    const existingIds = new Set(enabled.map((column) => column.id));
    let index = enabled.length + 1;
    while (existingIds.has(`c${index}`)) index += 1;

    return {
      id: `c${index}`,
      field: definition.value,
      label: definition.label,
      width: round3(width),
      gapAfter: Math.min(num(document.getElementById("billing-column-gap")?.value, 4), MAX_GAP),
      align: definition.align,
      paddingLeft: 2,
      paddingRight: 2,
      enabled: true,
      fontSize: 9,
      maxLines: definition.maxLines,
      truncate: definition.truncate,
      x: layout ? round3(layout.originX + layout.used) : 0,
    };
  }

  function renderColumnList() {
    if (!columnList) return;
    const itemTable = table();
    const columns = itemTable?.columns || [];
    columnList.innerHTML = "";
    if (columnsEmpty) {
      columnsEmpty.hidden = columns.length > 0;
    }

    columns.forEach((column, index) => {
      const card = document.createElement("div");
      card.className = "column-config-card";
      card.dataset.index = String(index);
      card.dataset.id = column.id;
      if (column.id === state.errorColumnId) card.classList.add("is-error");
      if (column.enabled === false) card.classList.add("is-disabled");

      const header = document.createElement("div");
      header.className = "column-config-header";

      const handle = document.createElement("span");
      handle.className = "column-drag-handle";
      handle.textContent = "⋮⋮";
      handle.draggable = true;
      handle.title = "Drag to reorder";

      const badge = document.createElement("span");
      badge.className = "column-index";
      badge.textContent = String(index + 1);

      const labelInput = document.createElement("input");
      labelInput.className = "column-label-input";
      labelInput.type = "text";
      labelInput.maxLength = 40;
      labelInput.value = column.label;
      labelInput.setAttribute("aria-label", `Column ${index + 1} name`);

      const toggle = document.createElement("label");
      toggle.className = "column-toggle";
      const enabledInput = document.createElement("input");
      enabledInput.type = "checkbox";
      enabledInput.className = "column-enabled";
      enabledInput.checked = column.enabled !== false;
      toggle.appendChild(enabledInput);
      toggle.appendChild(document.createTextNode(" Show"));

      const up = document.createElement("button");
      up.type = "button";
      up.className = "btn btn--small btn--ghost column-move";
      up.dataset.direction = "-1";
      up.textContent = "↑";
      up.title = "Move left";
      up.disabled = index === 0;

      const down = document.createElement("button");
      down.type = "button";
      down.className = "btn btn--small btn--ghost column-move";
      down.dataset.direction = "1";
      down.textContent = "↓";
      down.title = "Move right";
      down.disabled = index === columns.length - 1;

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn btn--small btn--ghost column-remove";
      remove.textContent = "✕";
      remove.title = "Remove column";

      header.append(handle, badge, labelInput, toggle, up, down, remove);

      const details = document.createElement("div");
      details.className = "column-config-details";

      const fieldLabel = document.createElement("label");
      fieldLabel.innerHTML = "<span>Data field</span>";
      const fieldSelect = document.createElement("select");
      fieldSelect.className = "column-data-field";
      for (const definition of COLUMN_FIELDS) {
        const option = document.createElement("option");
        option.value = definition.value;
        option.textContent = definition.label;
        fieldSelect.appendChild(option);
      }
      fieldSelect.value = column.field;
      fieldLabel.appendChild(fieldSelect);

      const grid = document.createElement("div");
      grid.className = "billing-grid";

      const numeric = (text, className, value, attrs = {}) => {
        const wrap = document.createElement("label");
        const span = document.createElement("span");
        span.textContent = text;
        const input = document.createElement("input");
        input.type = "number";
        input.className = className;
        input.value = value;
        for (const [key, attr] of Object.entries(attrs)) input.setAttribute(key, attr);
        wrap.append(span, input);
        return wrap;
      };

      const alignWrap = document.createElement("label");
      alignWrap.innerHTML = "<span>Alignment</span>";
      const alignSelect = document.createElement("select");
      alignSelect.className = "column-align";
      for (const value of ["left", "center", "right"]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value === "left" ? "Left" : value === "center" ? "Centre" : "Right";
        alignSelect.appendChild(option);
      }
      alignSelect.value = column.align;
      alignWrap.appendChild(alignSelect);

      const widthWrap = numeric("Width (pt)", "column-width", Math.round(column.width), {
        min: String(MIN_COLUMN_WIDTH),
        step: "0.5",
      });
      const resetWidth = document.createElement("button");
      resetWidth.type = "button";
      resetWidth.className = "btn btn--small btn--ghost column-reset-width";
      resetWidth.textContent = "↺";
      resetWidth.title = "Reset this width to the last saved value";
      widthWrap.appendChild(resetWidth);

      grid.append(
        widthWrap,
        numeric("Gap after (pt)", "column-gap", Math.round(column.gapAfter), {
          min: "0",
          max: String(MAX_GAP),
          step: "0.5",
        }),
        alignWrap,
        numeric("Left padding", "column-padding-left", column.paddingLeft, {
          min: "0",
          max: "20",
          step: "1",
        }),
        numeric("Right padding", "column-padding-right", column.paddingRight, {
          min: "0",
          max: "20",
          step: "1",
        }),
        numeric("Font size (pt)", "column-font-size", column.fontSize, {
          min: "6",
          max: "24",
          step: "0.5",
        }),
        numeric("Lines", "column-max-lines", column.maxLines, {
          min: "1",
          max: "3",
          step: "1",
        }),
      );

      const actions = document.createElement("div");
      actions.className = "billing-actions";
      const duplicate = document.createElement("button");
      duplicate.type = "button";
      duplicate.className = "btn btn--small btn--ghost column-duplicate";
      duplicate.textContent = "Duplicate";
      const removeWide = document.createElement("button");
      removeWide.type = "button";
      removeWide.className = "btn btn--small btn--ghost column-remove";
      removeWide.textContent = "Remove column";
      actions.append(duplicate, removeWide);

      details.append(fieldLabel, grid, actions);
      card.append(header, details);
      columnList.appendChild(card);
    });

    renderTablePanel();
    drawOverlay();
  }

  const cardIndex = (target) => {
    const card = target.closest?.(".column-config-card");
    if (!card) return -1;
    return Number(card.dataset.index);
  };

  function updateColumn(index, patch, { rebuild = false } = {}) {
    const columns = table()?.columns;
    if (!Array.isArray(columns) || !columns[index]) return;
    Object.assign(columns[index], patch);
    materializeColumns();
    renderTablePanel();
    drawOverlay();
    if (rebuild) renderColumnList();
  }

  if (columnList) {
    columnList.addEventListener("input", (event) => {
      const index = cardIndex(event.target);
      if (index < 0) return;
      const column = table()?.columns?.[index];
      if (!column) return;
      const el = event.target;

      if (el.classList.contains("column-label-input")) {
        column.label = el.value.slice(0, 40);
        return;
      }
      if (el.classList.contains("column-width")) {
        const value = Math.max(MIN_COLUMN_WIDTH, num(el.value, column.width));
        column.width = round3(value);
      } else if (el.classList.contains("column-gap")) {
        column.gapAfter = round3(Math.min(MAX_GAP, Math.max(0, num(el.value, column.gapAfter))));
      } else if (el.classList.contains("column-padding-left")) {
        column.paddingLeft = Math.min(20, Math.max(0, num(el.value, column.paddingLeft)));
      } else if (el.classList.contains("column-padding-right")) {
        column.paddingRight = Math.min(20, Math.max(0, num(el.value, column.paddingRight)));
      } else if (el.classList.contains("column-font-size")) {
        column.fontSize = Math.min(24, Math.max(6, num(el.value, column.fontSize)));
      } else if (el.classList.contains("column-max-lines")) {
        column.maxLines = Math.min(3, Math.max(1, Math.round(num(el.value, column.maxLines))));
      } else {
        return;
      }
      materializeColumns();
      renderTablePanel();
      drawOverlay();
    });

    columnList.addEventListener("change", (event) => {
      const index = cardIndex(event.target);
      if (index < 0) return;
      const column = table()?.columns?.[index];
      if (!column) return;
      const el = event.target;

      if (el.classList.contains("column-data-field")) {
        const definition = COLUMN_FIELD_MAP.get(el.value);
        const previousDefault =
          COLUMN_FIELD_MAP.get(column.field)?.label || column.label;
        column.field = el.value;
        if (definition) {
          if (column.label === previousDefault || !String(column.label).trim()) {
            column.label = definition.label;
          }
          column.truncate = definition.truncate;
        }
        materializeColumns();
        renderColumnList();
        return;
      }
      if (el.classList.contains("column-align")) {
        column.align = el.value;
        drawOverlay();
        return;
      }
      if (el.classList.contains("column-enabled")) {
        column.enabled = el.checked;
        materializeColumns();
        renderColumnList();
        return;
      }
      // Number inputs may have been emptied while typing; restore the stored
      // value so geometry can never become NaN.
      if (el.classList.contains("column-width")) {
        el.value = Math.round(column.width);
      } else if (el.classList.contains("column-gap")) {
        el.value = Math.round(column.gapAfter);
      }
      renderTablePanel();
      drawOverlay();
    });

    columnList.addEventListener("click", (event) => {
      const index = cardIndex(event.target);
      if (index < 0) return;
      const columns = table()?.columns;
      if (!Array.isArray(columns) || !columns[index]) return;
      const el = event.target;

      if (el.closest(".column-remove")) {
        columns.splice(index, 1);
        materializeColumns();
        renderColumnList();
        setFeedback("Column removed.", "ok");
        return;
      }
      if (el.closest(".column-duplicate")) {
        const source = columns[index];
        const existingIds = new Set(columns.map((column) => column.id));
        let suffix = 2;
        while (existingIds.has(`${source.id}-${suffix}`)) suffix += 1;
        const copy = {
          ...source,
          id: `${source.id}-${suffix}`,
          label: `${source.label} copy`.slice(0, 40),
        };
        columns.splice(index + 1, 0, copy);
        materializeColumns();
        renderColumnList();
        setFeedback("Column duplicated.", "ok");
        return;
      }
      if (el.closest(".column-reset-width")) {
        const stored = Number(state.savedWidths?.[columns[index].id]);
        const target = Number.isFinite(stored) ? stored : COLUMN_FIELD_MAP.get(columns[index].field).width;
        columns[index].width = Math.max(MIN_COLUMN_WIDTH, round3(target));
        materializeColumns();
        renderColumnList();
        return;
      }
      if (el.closest(".column-move")) {
        const direction = Number(el.dataset.direction);
        const target = index + direction;
        if (target < 0 || target >= columns.length) return;
        const [moved] = columns.splice(index, 1);
        columns.splice(target, 0, moved);
        materializeColumns();
        renderColumnList();
      }
    });
  }

  // Reordering by dragging a card header (desktop); the ↑ ↓ buttons cover touch.
  if (columnList) {
    columnList.addEventListener("dragstart", (event) => {
      const card = event.target.closest?.(".column-config-card");
      if (!card) return;
      state.dragColumn = Number(card.dataset.index);
    });
    columnList.addEventListener("dragover", (event) => {
      if (state.dragColumn === null || state.dragColumn === undefined) return;
      event.preventDefault();
    });
    columnList.addEventListener("drop", (event) => {
      const card = event.target.closest?.(".column-config-card");
      if (!card || state.dragColumn === null || state.dragColumn === undefined) return;
      event.preventDefault();
      const from = state.dragColumn;
      const to = Number(card.dataset.index);
      state.dragColumn = null;
      if (from === to) return;
      const columns = table()?.columns;
      if (!Array.isArray(columns)) return;
      const [moved] = columns.splice(from, 1);
      columns.splice(to, 0, moved);
      materializeColumns();
      renderColumnList();
    });
    columnList.addEventListener("dragend", () => {
      state.dragColumn = null;
    });
  }

  bind("billing-add-column", "click", () => {
    const itemTable = table();
    if (!itemTable) {
      setFeedback("Place the item table before adding columns.", "warn");
      return;
    }
    if (!Array.isArray(itemTable.columns)) itemTable.columns = [];
    itemTable.columns.push(newColumn());
    materializeColumns();
    renderColumnList();
    const card = columnList?.lastElementChild;
    card?.scrollIntoView({ block: "nearest" });
    setFeedback("Column added. Set its name, data field, width and gap.", "ok");
  });

  bind("billing-reset-columns", "click", () => {
    const itemTable = table();
    const columns = enabledColumns(itemTable);
    if (!columns.length) {
      setFeedback("There are no columns to distribute.", "warn");
      return;
    }
    const layout = computeLayout();
    const gaps = columns
      .slice(0, -1)
      .reduce((sum, column) => sum + num(column.gapAfter), 0);
    const available = Math.max(
      MIN_COLUMN_WIDTH * columns.length,
      layout.tableWidth - gaps,
    );
    const each = Math.floor((available / columns.length) * 2) / 2;
    for (const column of columns) column.width = Math.max(MIN_COLUMN_WIDTH, each);
    materializeColumns();
    renderColumnList();
    setFeedback("Widths distributed evenly across the table.", "ok");
  });

  bind("billing-show-guides", "change", (event) => {
    state.showGuides = Boolean(event.target.checked);
    if (!state.showGuides && handlesCanvas) {
      const ctx = handlesCanvas.getContext("2d");
      ctx.clearRect(0, 0, handlesCanvas.width, handlesCanvas.height);
    }
    drawOverlay();
  });

  bind("billing-table-width", "input", () => {
    const itemTable = table();
    if (!itemTable) return;
    const input = document.getElementById("billing-table-width");
    itemTable.tableWidth = round3(Math.max(MIN_COLUMN_WIDTH, num(input.value, itemTable.tableWidth)));
    materializeColumns();
    renderTablePanel();
    drawOverlay();
  });

  bind("billing-column-gap", "change", () => {
    const itemTable = table();
    if (!itemTable || !Array.isArray(itemTable.columns)) return;
    const value = Math.min(MAX_GAP, Math.max(0, num(document.getElementById("billing-column-gap").value, 0)));
    // Applies to every column so the whole table can be retuned in one edit;
    // the last column's gap is ignored by the geometry.
    for (const column of itemTable.columns) column.gapAfter = value;
    materializeColumns();
    renderColumnList();
    setFeedback(`Every column now has a ${value} pt gap after it.`, "ok");
  });

  bind("billing-rowheight", "change", () => {
    const itemTable = table();
    if (!itemTable) return;
    const input = document.getElementById("billing-rowheight");
    const rowHeight = Math.max(8, Math.min(60, num(input.value, itemTable.rowHeight)));
    input.value = rowHeight;
    itemTable.rowHeight = rowHeight;
    itemTable.baselineOffsetFromRowTop = Math.min(itemTable.baselineOffsetFromRowTop, rowHeight);
    // Row height decides how many text lines a cell can hold.
    for (const column of itemTable.columns || []) {
      const capacity = Math.max(1, Math.floor((rowHeight + 0.001) / (num(column.fontSize, 9) * 1.2)));
      column.maxLines = Math.min(column.maxLines, capacity);
    }
    renderColumnList();
  });

  bind("billing-maxrows", "change", () => {
    const itemTable = table();
    if (!itemTable) return;
    const input = document.getElementById("billing-maxrows");
    const rows = Math.max(1, Math.min(40, Math.round(num(input.value, itemTable.maxRowsFirstPage))));
    input.value = rows;
    itemTable.maxRowsFirstPage = rows;
    renderTablePanel();
    drawOverlay();
  });

  // -------------------------------------------------------------------------
  // Optional header suggestion — never applied automatically
  // -------------------------------------------------------------------------
  async function suggestColumns() {
    const itemTable = table();
    if (!itemTable) {
      setFeedback("Place the item table first.", "warn");
      return;
    }
    const button = document.getElementById("billing-suggest-columns");
    if (button) button.disabled = true;
    try {
      const response = await fetch(config.measureHeadersUrl, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          versionId: config.versionId,
          geometry: {
            originX: itemTable.originX,
            originY: itemTable.originY,
            rowHeight: itemTable.rowHeight,
            tableWidth: itemTable.tableWidth,
            page: state.page,
          },
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) {
        const reasons = {
          no_header_text_found: "No printed item headings were found near the table.",
          no_matching_headers: "The printed headings were not recognised.",
          missing_item_table: "Place the item table first.",
        };
        setFeedback(reasons[result.reason] || "Headings could not be read from this PDF.", "warn");
        return;
      }
      if (!result.columns?.length) {
        setFeedback("No printed item headings were found near the table.", "warn");
        return;
      }
      itemTable.columns = result.columns.map((column, index) => ({
        id: column.id || `c${index + 1}`,
        field: column.field,
        label: column.label,
        width: column.width,
        gapAfter: num(column.gapAfter, 0),
        align: column.align,
        paddingLeft: num(column.paddingLeft, 2),
        paddingRight: num(column.paddingRight, 2),
        enabled: column.enabled !== false,
        fontSize: num(column.fontSize, 9),
        maxLines: num(column.maxLines, 1),
        truncate: column.field === "description",
        x: column.x ?? itemTable.originX,
      }));
      materializeColumns();
      renderColumnList();
      setFeedback(
        `Suggested ${itemTable.columns.length} columns from the printed headings. Review them before saving.`,
        "ok",
      );
    } catch {
      setFeedback("Headings could not be read from this PDF.", "warn");
    } finally {
      if (button) button.disabled = false;
    }
  }

  bind("billing-suggest-columns", "click", suggestColumns);

  // -------------------------------------------------------------------------
  // Field positions (unchanged behaviour)
  // -------------------------------------------------------------------------
  function fieldSummary(key, field) {
    const lines = field.maxLines === 1 ? "1 line" : `${field.maxLines} lines`;
    return `${FIELD_LABELS[key] || key} · ${field.fontSize} pt · Max ${Math.round(
      field.maxWidth,
    )} pt · ${lines}`;
  }

  function renderFieldList() {
    if (!fieldList) return;
    fieldList.innerHTML = "";
    const mapping = state.mapping;
    if (!mapping) return;
    const entries = Object.entries(mapping.fields || {});
    if (!entries.length) {
      const li = document.createElement("li");
      li.textContent = "No fields placed yet.";
      fieldList.appendChild(li);
    }
    for (const [key, field] of entries) {
      const li = document.createElement("li");
      if (key === state.selectedField) li.classList.add("is-selected");
      if (key === state.errorField) li.classList.add("is-error");

      const select = document.createElement("button");
      select.type = "button";
      select.className = "billing-field-button";
      select.textContent = fieldSummary(key, field);
      select.addEventListener("click", () => selectField(key));

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn btn--small btn--ghost";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        delete mapping.fields[key];
        if (state.selectedField === key) state.selectedField = null;
        if (state.errorField === key) state.errorField = null;
        renderFieldList();
        drawOverlay();
      });
      li.appendChild(select);
      li.appendChild(remove);
      fieldList.appendChild(li);
    }
  }

  function rowLineCapacity(rowHeight, fontSize) {
    return Math.max(1, Math.floor((Number(rowHeight) + 0.001) / (Number(fontSize) * 1.2)));
  }

  /**
   * The amount-in-words suffix style. "auto" keeps no stored choice, so the
   * server detects whether the vendor PDF already prints "Rupees only".
   */
  function syncWordsStyle(field) {
    const wrap = document.getElementById("billing-words-style-wrap");
    const select = document.getElementById("billing-words-style");
    const isWords = state.selectedField === "amountInWords";
    if (wrap) wrap.style.display = isWords ? "" : "none";
    if (select && isWords) select.value = field?.wordsStyle || "auto";
  }

  function selectedWordsStyle() {
    return document.getElementById("billing-words-style")?.value || "auto";
  }

  function copyTotalsForContinuation(mapping) {
    const keys = ["subtotal", "discount", "parcelCharge", "cgst", "sgst", "total", "amountInWords"];
    const totals = {};
    for (const key of keys) {
      if (mapping.fields[key]) totals[key] = { ...mapping.fields[key] };
    }
    return Object.keys(totals).length ? totals : null;
  }

  // Anchored text needs room in the direction it grows: a right-aligned field
  // at x can only use the space to its left, a centered field half the
  // available width on each side. Computing this as `pageWidth - x` gave
  // right-margin fields a ~24pt budget and made every value overflow.
  function fitWidth(requested, x, align, pageWidth) {
    const leftRoom = Math.max(10, x - 24);
    const rightRoom = Math.max(10, pageWidth - x - 24);
    const room =
      align === "right"
        ? leftRoom
        : align === "center"
          ? Math.max(10, Math.min(leftRoom, rightRoom) * 2)
          : rightRoom;
    return Math.round(Math.max(10, Math.min(requested, room)) * 1000) / 1000;
  }

  function defaultFields(width, height) {
    return {
      invoiceNumber: { x: width - 48, y: height - 96, align: "right", fontSize: 10, font: "bold", maxWidth: 160, maxLines: 1 },
      invoiceDate: { x: width - 48, y: height - 114, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      customerName: { x: 48, y: height - 150, align: "left", fontSize: 10, font: "medium", maxWidth: 220, maxLines: 1 },
      subtotal: { x: width - 48, y: 260, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      discount: { x: width - 48, y: 244, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      parcelCharge: { x: width - 48, y: 228, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      total: { x: width - 48, y: 200, align: "right", fontSize: 12, font: "bold", maxWidth: 160, maxLines: 1 },
      amountInWords: { x: 48, y: 160, align: "left", fontSize: 9, font: "regular", maxWidth: width - 96, maxLines: 3 },
    };
  }

  /**
   * A box narrower than four characters cannot print any value, so those saved
   * widths are unusable: they come from the old anchor math that gave
   * right-margin fields a ~24 pt budget. Widen them to the field's default and
   * report it, rather than failing every sample with no way to tell which field
   * is wrong.
   */
  function repairFieldWidths() {
    const mapping = state.mapping;
    if (!mapping || !mapping.fields) return [];
    const { width } = pageSize();
    const defaults = defaultFields(width, pageSize().height);
    const repaired = [];
    for (const [key, field] of Object.entries(mapping.fields)) {
      const floor = Number(field.fontSize) * 4;
      if (!(Number(field.maxWidth) >= floor)) {
        const target = defaults[key]?.maxWidth || 160;
        field.maxWidth = fitWidth(target, field.x, field.align, width);
        repaired.push(key);
      }
      if (!(Number(field.lineHeight) >= Number(field.fontSize))) {
        field.lineHeight = Math.round(Number(field.fontSize) * 1.25 * 1000) / 1000;
      }
    }
    return repaired;
  }

  function syncControls(field) {
    const align = document.getElementById("billing-align");
    const fontSize = document.getElementById("billing-fontsize");
    const maxWidth = document.getElementById("billing-maxwidth");
    const maxLines = document.getElementById("billing-maxlines");
    const select = document.getElementById("billing-field-select");
    if (align) align.value = field.align || "left";
    if (fontSize) fontSize.value = field.fontSize;
    if (maxWidth) maxWidth.value = Math.round(field.maxWidth);
    if (maxLines) maxLines.value = field.maxLines;
    if (select && state.selectedField && select.querySelector(`option[value="${state.selectedField}"]`)) {
      select.value = state.selectedField;
    }
    syncWordsStyle(field);
  }

  function selectField(key) {
    const field = state.mapping?.fields?.[key];
    if (!field) return;
    state.selectedField = key;
    syncControls(field);
    renderFieldList();
    drawOverlay();
  }

  // Editing an already-placed field updates that field directly, so changing
  // Max width / Max lines does not require re-placing it and never resets the
  // other configured values.
  function applyControls() {
    const key = state.selectedField;
    const field = state.mapping?.fields?.[key];
    if (!field) return;
    const { width } = pageSize();
    const alignEl = document.getElementById("billing-align");
    const sizeEl = document.getElementById("billing-fontsize");
    const widthEl = document.getElementById("billing-maxwidth");
    const linesEl = document.getElementById("billing-maxlines");
    const align = alignEl?.value || field.align;
    const fontSize = Number(sizeEl?.value) || field.fontSize;
    const requested = Number(widthEl?.value) || field.maxWidth;
    const maxLines = Math.max(
      1,
      Math.min(5, Math.round(Number(linesEl?.value) || field.maxLines)),
    );
    field.align = align;
    field.fontSize = fontSize;
    field.lineHeight = Math.round(fontSize * 1.25 * 1000) / 1000;
    field.maxWidth = fitWidth(requested, field.x, align, width);
    field.maxLines = maxLines;
    if (key === "amountInWords") {
      const wordsStyle = selectedWordsStyle();
      if (wordsStyle === "auto") delete field.wordsStyle;
      else field.wordsStyle = wordsStyle;
    }
    if (state.errorField === key) state.errorField = null;
    renderFieldList();
    drawOverlay();
  }

  function showError(payload, fallback) {
    setFeedback(payload?.error || fallback, "err");
    const field = payload?.details?.field || null;
    state.errorField = field;
    state.errorColumnId = payload?.details?.columnId || null;
    if (field && state.mapping?.fields?.[field]) {
      state.selectedField = field;
      syncControls(state.mapping.fields[field]);
    }
    if (state.errorColumnId) renderColumnList();
    renderFieldList();
    if (field) {
      fieldList?.querySelector("li.is-error")?.scrollIntoView({ block: "nearest" });
    }
    if (state.errorColumnId) {
      columnList?.querySelector(".column-config-card.is-error")?.scrollIntoView({
        block: "nearest",
      });
    }
  }

  function applyDefaultPositions() {
    const mapping = ensureMappingDefaults();
    const { width, height } = pageSize();
    const defaults = defaultFields(width, height);
    for (const [key, value] of Object.entries(defaults)) {
      if (!mapping.fields[key]) {
        mapping.fields[key] = {
          ...value,
          maxWidth: fitWidth(value.maxWidth, value.x, value.align, width),
          lineHeight: Math.round(value.fontSize * 1.25 * 1000) / 1000,
        };
      }
    }
    repairFieldWidths();

    // A default table area only. Columns are always the vendor's decision, so
    // this never invents any — an existing column layout is left untouched.
    if (!mapping.itemTable) {
      const rowHeight = 22;
      const originX = 48;
      mapping.itemTable = {
        originX,
        originY: height - 300,
        tableWidth: Math.round(width - originX - 24),
        rowHeight,
        maxRowsFirstPage: 10,
        baselineOffsetFromRowTop: 11,
        columns: [],
        continuation: { originY: height - 110, bottomMargin: 60, showPageNumbers: true },
      };
    }
    if (!mapping.continuationTotals) {
      mapping.continuationTotals = copyTotalsForContinuation(mapping);
    }
    normalizeTableForEditor();
    materializeColumns();
    renderFieldList();
    renderColumnList();
    setFeedback(
      "Default positions applied. Place the table, add your columns, save, then generate a sample.",
      "warn",
    );
  }

  async function saveMapping({ silent } = {}) {
    const mapping = ensureMappingDefaults();
    const wasFrozen = config.mappingFrozen;
    config.mappingFrozen = false; // allow saving a draft only

    materializeColumns();

    const response = await fetch(config.saveUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        versionId: draftVersionId || config.versionId,
        mapping,
      }),
    });
    config.mappingFrozen = wasFrozen;
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) {
      showError(payload, "Could not save the layout.");
      return null;
    }
    // Adopt the server's materialised mapping and keep the draft id in sync.
    adoptSavedVersion(payload);
    if (!silent) setFeedback("Layout saved.", "ok");
    return {
      ok: true,
      versionId: payload.versionId || draftVersionId || config.versionId,
      mapping: payload.mapping || state.mapping,
    };
  }

  // -------------------------------------------------------------------------
  // Canvas interaction: placement, boundary drag, table-width drag
  // -------------------------------------------------------------------------
  const interactiveSurface = handlesCanvas || canvas;

  function hitTest(clientX, clientY) {
    const itemTable = table();
    if (!itemTable || !state.showGuides) return null;
    const layout = computeLayout();
    if (!layout) return null;
    const rect = canvas.getBoundingClientRect();
    if (
      clientY < rect.top ||
      clientY > rect.bottom ||
      clientX < rect.left ||
      clientX > rect.right
    ) {
      return null;
    }
    const x = clientX - rect.left;
    const tolerance = HANDLE_HIT_PX;
    const rightPx = (layout.rightEdge / pageSize().width) * rect.width;
    if (Math.abs(x - rightPx) <= tolerance) {
      return { type: "tableWidth", handle: "right" };
    }
    for (const item of layout.items) {
      const edgePx = ((item.x + item.width) / pageSize().width) * rect.width;
      if (Math.abs(x - edgePx) <= tolerance) {
        return { type: "width", column: item.column, widthPx: edgePx };
      }
    }
    return null;
  }

  function placeTable(point) {
    const mapping = ensureMappingDefaults();
    const { width, height } = pageSize();
    const originX = Math.min(Math.max(0, point.x), width - 40);
    const originY = Math.min(Math.max(0, point.y), height - 20);

    if (mapping.itemTable) {
      // Moving the table keeps the vendor's columns and their configuration.
      mapping.itemTable.originX = originX;
      mapping.itemTable.originY = originY;
    } else {
      mapping.itemTable = {
        originX,
        originY,
        tableWidth: Math.round(width - originX - 24),
        rowHeight: num(document.getElementById("billing-rowheight")?.value, 22),
        maxRowsFirstPage: num(document.getElementById("billing-maxrows")?.value, 10),
        baselineOffsetFromRowTop: 11,
        // No columns: placing the table must not invent a layout.
        columns: [],
        continuation: { originY: height - 110, bottomMargin: 60, showPageNumbers: true },
      };
    }
    if (state.page !== (mapping.page || 0)) mapping.page = state.page;
    if (!mapping.continuationTotals) mapping.continuationTotals = copyTotalsForContinuation(mapping);
    normalizeTableForEditor();
    materializeColumns();
    state.mode = null;
    if (modeEl) modeEl.textContent = "No placement mode selected.";
    renderColumnList();
    setFeedback(
      "Item table placed. Adjust its width and rows, then add columns.",
      "ok",
    );
  }

  function placeField(point) {
    const mapping = ensureMappingDefaults();
    const select = document.getElementById("billing-field-select");
    const key = select?.value;
    if (!key) {
      setFeedback("Choose a field to place.", "warn");
      return;
    }
    const size = pageSize();
    const align = document.getElementById("billing-align").value;
    const fontSize = Number(document.getElementById("billing-fontsize").value) || 10;
    const requested = Number(document.getElementById("billing-maxwidth").value) || 160;
    const maxLines = Math.max(
      1,
      Math.min(5, Number(document.getElementById("billing-maxlines").value) || 1),
    );
    mapping.fields[key] = {
      x: point.x,
      y: point.y,
      align,
      fontSize,
      font:
        mapping.fields[key]?.font ||
        (key === "total" || key === "invoiceNumber" ? "bold" : "regular"),
      maxWidth: fitWidth(requested, point.x, align, size.width),
      maxLines,
      lineHeight: Math.round(fontSize * 1.25 * 1000) / 1000,
      truncate: false,
    };
    if (key === "amountInWords") {
      const wordsStyle = selectedWordsStyle();
      if (wordsStyle !== "auto") mapping.fields[key].wordsStyle = wordsStyle;
    }
    state.selectedField = key;
    state.errorField = null;
    syncControls(mapping.fields[key]);
    state.mode = null;
    if (modeEl) modeEl.textContent = "No placement mode selected.";
    renderFieldList();
    drawOverlay();
    setFeedback(`Placed ${FIELD_LABELS[key] || key}.`, "ok");
  }

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    const hit = hitTest(event.clientX, event.clientY);
    if (!hit) return;
    const itemTable = table();
    if (!itemTable) return;
    event.preventDefault();
    interactiveSurface.setPointerCapture?.(event.pointerId);

    if (hit.type === "width") {
      const layout = computeLayout();
      const remaining = Math.max(0, layout.remaining);
      state.drag = {
        type: "width",
        column: hit.column,
        startWidth: hit.column.width,
        maxWidth: round3(hit.column.width + remaining),
        moved: false,
      };
    } else {
      const layout = computeLayout();
      state.drag = {
        type: "tableWidth",
        startWidth: layout.tableWidth,
        minWidth: Math.max(MIN_COLUMN_WIDTH, layout.used),
        moved: false,
      };
    }
  }

  function onPointerMove(event) {
    if (!state.drag) {
      const hit = hitTest(event.clientX, event.clientY);
      interactiveSurface.style.cursor = hit ? "col-resize" : state.mode ? "crosshair" : "default";
      return;
    }
    const layout = computeLayout();
    if (!layout) return;
    const pointerX = pointerToPdfX(event.clientX);

    if (state.drag.type === "width") {
      const column = state.drag.column;
      const columnStart = layout.items.find((item) => item.column === column)?.x ?? layout.originX;
      const maxWidth = Math.max(MIN_COLUMN_WIDTH, state.drag.maxWidth);
      const width = Math.min(
        maxWidth,
        Math.max(MIN_COLUMN_WIDTH, round3(pointerX - columnStart)),
      );
      if (width !== column.width) {
        column.width = width;
        state.drag.moved = true;
        materializeColumns();
        syncColumnCardWidth(column);
        renderTablePanel();
        drawOverlay();
      }
    } else {
      const width = round3(
        Math.max(state.drag.minWidth, Math.min(pointerX - layout.originX, pageSize().width - layout.originX - 12)),
      );
      const itemTable = table();
      if (width !== itemTable.tableWidth) {
        itemTable.tableWidth = width;
        state.drag.moved = true;
        materializeColumns();
        renderTablePanel();
        drawOverlay();
      }
    }
  }

  function syncColumnCardWidth(column) {
    const card = columnList?.querySelector(`.column-config-card[data-id="${column.id}"]`);
    const input = card?.querySelector(".column-width");
    if (input && document.activeElement !== input) input.value = Math.round(column.width);
  }

  function onPointerUp(event) {
    if (!state.drag) {
      // A click that did not drag is a placement click.
      if (!state.mode) {
        return;
      }
      const point = pixelsToPdf(event);
      if (state.mode === "field") placeField(point);
      else if (state.mode === "table") placeTable(point);
      return;
    }
    const drag = state.drag;
    state.drag = null;
    if (drag.moved) {
      materializeColumns();
      renderTablePanel();
      drawOverlay();
      setFeedback(
        drag.type === "width"
          ? "Column width updated. Save to keep it."
          : "Table width updated. Save to keep it.",
        "ok",
      );
    }
  }

  if (interactiveSurface) {
    interactiveSurface.addEventListener("pointerdown", onPointerDown);
    interactiveSurface.addEventListener("pointermove", onPointerMove);
    interactiveSurface.addEventListener("pointerup", onPointerUp);
    interactiveSurface.addEventListener("pointercancel", () => {
      state.drag = null;
    });
    interactiveSurface.addEventListener("pointerleave", (event) => {
      if (!state.drag) interactiveSurface.style.cursor = "default";
    });
  }

  bind("billing-mode-field", "click", () => {
    state.mode = "field";
    if (modeEl) modeEl.textContent = "Click the PDF where the selected field's baseline should sit.";
  });
  bind("billing-mode-table", "click", () => {
    state.mode = "table";
    if (modeEl) modeEl.textContent = "Click the PDF at the top-left corner of the item table area.";
  });
  bind("billing-defaults", "click", applyDefaultPositions);
  bind("billing-words-style", "change", applyControls);
  bind("billing-save", "click", () => saveMapping());
  bind("billing-preview", "click", async () => {
    const btn = document.getElementById("billing-preview");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Saving + generating…";
    }

    const saved = await saveMapping({ silent: true });
    if (!saved) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Save + sample invoice";
      }
      return;
    }

    // Generate the sample from the exact version we just persisted. Do not fall
    // back to a page-load version id that may still point at the old active
    // template.
    const targetVersionId = saved.versionId || draftVersionId || config.versionId;
    const response = await fetch(config.previewUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ versionId: targetVersionId }),
    });
    const result = await response.json().catch(() => ({}));
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Save + sample invoice";
    }
    if (!response.ok || !result.ok) {
      showError(result, "Could not generate the sample invoice.");
      return;
    }
    state.errorField = null;
    state.errorColumnId = null;
    renderFieldList();
    renderColumnList();
    setFeedback("Sample invoice generated. Opening it in a new tab.", "ok");
    window.open(result.sampleUrl || config.sampleUrl, "_blank", "noopener");
  });

  bind("billing-activate", "click", async () => {
    if (!config.activateUrl) return;
    const btn = document.getElementById("billing-activate");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Activating…";
    }

    const saved = await saveMapping({ silent: true });
    if (!saved) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Activate template";
      }
      return;
    }

    const targetVersionId = saved.versionId || draftVersionId || config.versionId;
    const response = await fetch(config.activateUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ versionId: targetVersionId, mapping: state.mapping }),
    });
    const result = await response.json().catch(() => ({}));
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Activate template";
    }
    if (!response.ok || !result.ok) {
      showError(result, "Could not activate the template.");
      return;
    }
    setFeedback("Template activated. Invoices will use your design.", "ok");
    setTimeout(() => window.location.reload(), 800);
  });

  bind("billing-update", "click", async () => {
    if (!config.updateUrl) return;
    const btn = document.getElementById("billing-update");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Updating…";
    }

    const mapping = ensureMappingDefaults();
    materializeColumns();

    setFeedback("Switching to editable draft…", "ok");
    const result = await fetch(config.updateUrl, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ versionId: config.versionId, mapping }),
    });
    const payload = await result.json().catch(() => ({}));
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Update Template";
    }
    if (!result.ok || !payload.ok) {
      showError(payload, "Could not create update template.");
      return;
    }

    // The transition already persisted the mapping that was on screen. Adopt
    // the returned draft id, then reload so the editor re-renders in draft mode
    // around that exact version (Save positions, sample, activate). Reloading
    // is safe: nothing typed is lost because the server just saved it.
    adoptSavedVersion(payload);
    setFeedback(
      payload.duplicate
        ? "Draft already exists. Continuing editing."
        : "Update template created. Edit the layout and save when ready.",
      "ok",
    );
    window.location.reload();
  });

  for (const id of ["billing-align", "billing-fontsize", "billing-maxwidth", "billing-maxlines"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener("input", applyControls);
    el.addEventListener("change", applyControls);
  }

  bind("billing-field-select", "change", () => {
    const select = document.getElementById("billing-field-select");
    if (select.value && state.mapping?.fields?.[select.value]) {
      selectField(select.value);
      return;
    }
    state.selectedField = null;
    syncWordsStyle(null);
    renderFieldList();
    drawOverlay();
  });

  (async () => {
    try {
      const pdf = await loadPdf();
      state.pdfPage = await pdf.getPage((state.mapping?.page || 0) + 1);
      const container = document.getElementById("billing-canvas-stack");
      const baseViewport = state.pdfPage.getViewport({ scale: 1 });
      const targetWidth = Math.max(280, container.clientWidth || 520);
      state.scale = targetWidth / baseViewport.width;
      state.viewport = state.pdfPage.getViewport({ scale: state.scale });
      canvas.width = state.viewport.width;
      canvas.height = state.viewport.height;
      await state.pdfPage.render({
        canvasContext: canvas.getContext("2d"),
        viewport: state.viewport,
      }).promise;

      const repaired = config.mappingFrozen ? [] : repairFieldWidths();
      normalizeTableForEditor();
      materializeColumns();
      state.savedWidths = Object.fromEntries(
        (table()?.columns || []).map((column) => [column.id, column.width]),
      );
      renderFieldList();
      renderColumnList();

      if (repaired.length) {
        const names = repaired.map((key) => FIELD_LABELS[key] || key).join(", ");
        setFeedback(
          `Widened fields that were too narrow to print any value: ${names}. Review them, then save to keep the fix.`,
          "warn",
        );
      } else if (config.mappingFrozen) {
        const tooNarrow = Object.entries(state.mapping?.fields || {})
          .filter(([, field]) => !(Number(field.maxWidth) >= Number(field.fontSize) * 4))
          .map(([key]) => FIELD_LABELS[key] || key);
        if (tooNarrow.length) {
          setFeedback(
            `${tooNarrow.join(", ")}: the saved Max width is too small to print a value. Upload this PDF again to create a new version and correct the positions.`,
            "err",
          );
        }
      }
    } catch (error) {
      setFeedback(error.message || "Could not preview the PDF.", "err");
    }
  })();

  async function loadPdf() {
    const response = await fetch(config.fileUrl, { credentials: "same-origin" });
    if (!response.ok) throw new Error("Could not load the template PDF.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    return pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
  }

  window.addEventListener("resize", () => {
    if (!state.viewport) return;
    drawOverlay();
  });
}
