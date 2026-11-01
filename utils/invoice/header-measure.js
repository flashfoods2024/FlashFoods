import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import path from "node:path";

/**
 * Measure static table header positions from the template PDF using pdf.js.
 * Returns X coordinates (PDF points) for each recognized column header.
 *
 * @param {Uint8Array|Buffer} templateBytes - The original template PDF bytes
 * @param {number} pageIndex - Page index containing the table (0-based)
 * @param {number} tableOriginY - Table origin Y from mapping (top of first row)
 * @param {number} rowHeight - Row height from mapping
 * @returns {Promise<{ok: boolean, headers?: Record<string, number>, reason?: string}>}
 *   headers keys: "serial", "description", "quantity", "rate", "amount"
 *   values are X positions (left edge of header text) in PDF points
 */
export async function measureTableHeaders(templateBytes, pageIndex, tableOriginY, rowHeight) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = `file://${path.join(process.cwd(), "public", "vendor", "pdfjs", "pdf.worker.min.mjs")}`;
  pdfjsLib.GlobalWorkerOptions.workerPort = null; // Disable worker in Node

  let doc;
  try {
    const data = templateBytes instanceof Buffer ? new Uint8Array(templateBytes) : templateBytes;
    doc = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  } catch (err) {
    return { ok: false, reason: `pdf_load_failed: ${err.message}` };
  }

  if (pageIndex >= doc.numPages) {
    return { ok: false, reason: "page_index_out_of_range" };
  }

  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });

  const textContent = await page.getTextContent();
  const items = textContent.items;

  if (!items.length) {
    return { ok: false, reason: "no_text_items" };
  }

  // A heading row sits above the first item row. How far above depends on the
  // vendor's design, so the band is generous: measurement is only a suggestion
  // and a wider band cannot move a manually configured column.
  const headerBandTop = tableOriginY + rowHeight * 0.2;
  const headerBandBottom = tableOriginY + Math.max(rowHeight * 2.5, 36);

  const headerItems = items.filter((item) => {
    const y = item.transform[5];
    return y >= headerBandTop && y <= headerBandBottom;
  });

  if (!headerItems.length) {
    const fallbackItems = items.filter((item) => {
      const y = item.transform[5];
      return y >= tableOriginY && y <= tableOriginY + Math.max(rowHeight * 4, 60);
    });
    if (!fallbackItems.length) {
      return { ok: false, reason: "no_header_text_found" };
    }
    return measureFromItems(fallbackItems);
  }

  return measureFromItems(headerItems);
}
/**
 * Match text items to known column headers and extract X positions.
 */
function measureFromItems(items) {
  const normalize = (str) => String(str || "").trim().toLowerCase().replace(/\s+/g, " ");

  const patterns = {
    serial: [/^#$/, /^no\.?$/, /^item\s*$/i, /^s\.?no\.?$/i, /^sr\.?no\.?$/i],
    description: [
      /^goods\s+description$/i,
      /^description$/i,
      /^item\s+description$/i,
      /^particulars$/i,
      /^details$/i,
    ],
    quantity: [
      /^qty\.?$/i,
      /^quantity$/i,
      /^qnt\.?$/i,
    ],
    unitRate: [
      /^rate$/i,
      /^unit\s+rate$/i,
      /^price$/i,
      /^unit\s+price$/i,
    ],
    lineAmount: [
      /^amount$/i,
      /^line\s+amount$/i,
      /^total$/i,
      /^value$/i,
    ],
  };

  const found = {};

  for (const item of items) {
    const text = normalize(item.str);
    if (!text) continue;

    const x = item.transform[4];

    for (const [key, regexes] of Object.entries(patterns)) {
      if (found[key]) continue;
      for (const regex of regexes) {
        if (regex.test(text)) {
          found[key] = Math.round(x * 1000) / 1000;
          break;
        }
      }
    }
  }

  if (Object.keys(found).length >= 2) {
    return { ok: true, headers: found };
  }

  if (Object.keys(found).length > 0) {
    return { ok: true, headers: found, partial: true };
  }

  return { ok: false, reason: "no_matching_headers" };
}

/**
 * Build a column layout suggestion from measured header positions.
 *
 * Suggestion only: the vendor applies it explicitly or types their own numbers.
 * Columns are returned in printed order, each starting at its measured heading,
 * with the width running to the next printed heading. Nothing is shifted to fit
 * (an earlier version moved columns left, which silently broke the alignment it
 * was supposed to produce) and nothing overrides a manual layout.
 *
 * @param {Record<string, number>} measuredHeaders - Output from measureTableHeaders
 * @param {number} originX - Table origin X (left edge of table)
 * @param {number} pageWidth - Page width in points
 * @param {{tableWidth?: number}} [options]
 * @returns {{columns: Array<object>, tableWidth: number, usedWidth: number}}
 */
export function buildColumnsFromMeasured(measuredHeaders, originX, pageWidth, options = {}) {
  const margin = 24;
  const maxX = pageWidth - margin;
  const tableWidth = Number.isFinite(Number(options.tableWidth))
    ? Number(options.tableWidth)
    : Math.max(10, maxX - originX);
  const tableRight = originX + tableWidth;

  const columnOrder = [
    { field: "serial", label: "#", align: "center", defaultWidth: 24 },
    { field: "description", label: "Description", align: "left", defaultWidth: 200 },
    { field: "quantity", label: "Quantity", align: "center", defaultWidth: 50 },
    { field: "unitRate", label: "Unit Rate", align: "right", defaultWidth: 80 },
    { field: "lineAmount", label: "Line Amount", align: "right", defaultWidth: 90 },
  ];

  const measured = columnOrder
    .map((definition) => ({ definition, x: measuredHeaders?.[definition.field] }))
    .filter(
      (entry) =>
        Number.isFinite(entry.x) && entry.x >= originX && entry.x <= tableRight,
    )
    .sort((a, b) => a.x - b.x);

  if (!measured.length) {
    return { columns: [], tableWidth, usedWidth: 0 };
  }

  const columns = measured.map((entry, index) => {
    const next = measured[index + 1];
    const available = next ? next.x - entry.x : tableRight - entry.x;
    const width = Math.max(
      10,
      Math.min(available, next ? available : entry.definition.defaultWidth),
    );
    return {
      id: `c${index + 1}`,
      field: entry.definition.field,
      label: entry.definition.label,
      width: Math.round(width * 1000) / 1000,
      gapAfter: 0,
      align: entry.definition.align,
      paddingLeft: 2,
      paddingRight: 2,
      enabled: true,
      fontSize: 9,
      maxLines: entry.definition.field === "description" ? 2 : 1,
    };
  });

  const usedWidth = columns.reduce((sum, column) => sum + column.width, 0);
  return { columns, tableWidth, usedWidth: Math.round(usedWidth * 1000) / 1000 };
}