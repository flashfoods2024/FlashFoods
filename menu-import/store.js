import fs from "node:fs/promises";

/**
 * In-memory staging store for menu import sessions.
 *
 * Holds uploaded file metadata and staged results WITHOUT writing to MongoDB.
 * Future OCR/PDF/AI parsers will write their results into this store.
 * A TTL sweep could be added later for production use.
 */

const sessions = new Map();

/**
 * @param {string} id – Unique import session ID
 * @param {object} data – Session payload
 *   .filePath    – Absolute path to the temp file
 *   .fileName    – Original file name
 *   .fileSize    – File size in bytes
 *   .mimeType    – Detected MIME type
 *   .vendorId    – The vendor this import belongs to
 *   .shopId      – The shop the items will be added to
 *   .status      – 'uploaded' | 'validating' | 'ready' | 'processing' | 'complete' | 'error'
 *   .parsed      – Array of parsed items (populated by OCR/parser later)
 *   .preview     – Preview-friendly item structure (populated by preview.js)
 *   .ocrResult   – { text, confidence, metadata } from OCR extraction (legacy)
 *   .visionResult – { items, rawText, metadata } from Vision AI extraction
 *   .errors      – Array of validation/parse errors
 *   .createdAt   – ISO timestamp
 */
export function setSession(id, data) {
  sessions.set(id, { ...data, createdAt: new Date().toISOString() });
}

export function getSession(id) {
  return sessions.get(id) || null;
}

export function updateSession(id, patch) {
  const existing = sessions.get(id);
  if (existing) {
    sessions.set(id, { ...existing, ...patch });
  }
}

export function removeSession(id) {
  sessions.delete(id);
}

/**
 * Single-flight claim for a confirm/import request.
 *
 * Synchronous by design: JavaScript runs this to completion before any await,
 * so two requests for the same import session can never both claim it. A
 * repeated request returns `{ ok: false }` instead of inserting again.
 */
export function beginImportClaim(id) {
  const session = sessions.get(id);
  if (!session) return { ok: false, reason: "missing" };
  if (session.importInFlight) return { ok: false, reason: "in_progress" };

  const next = {
    ...session,
    importInFlight: true,
    importStatus: "importing",
    // Rows already written by an earlier partial attempt. A retry skips them,
    // so a failed import never duplicates successful inserts.
    importedIndexes: Array.isArray(session.importedIndexes) ? session.importedIndexes : [],
  };
  sessions.set(id, next);
  return { ok: true, session: next };
}

/** Record one submitted row as written so a retry can skip it. */
export function markImportItemImported(id, index) {
  const session = sessions.get(id);
  if (!session) return;
  const importedIndexes = Array.isArray(session.importedIndexes)
    ? session.importedIndexes.slice()
    : [];
  if (!importedIndexes.includes(index)) importedIndexes.push(index);
  sessions.set(id, { ...session, importedIndexes });
}

/** Release the in-flight claim; the session stays available for a retry. */
export function endImportClaim(id) {
  const session = sessions.get(id);
  if (!session) return;
  sessions.set(id, {
    ...session,
    importInFlight: false,
    importStatus: session.importStatus === "importing" ? "partial" : session.importStatus,
  });
}

/**
 * Discard every staged import that belongs to one shop.
 *
 * Staged imports are not database records, but they can contain a temporary
 * upload and a server-side preview which could otherwise be confirmed after a
 * menu reset. Remove the session before attempting file cleanup so a cleanup
 * failure cannot leave an import available for confirmation.
 */
export async function discardSessionsForShop(shopId) {
  const targetShopId = String(shopId || "");
  let discarded = 0;
  const errors = [];

  for (const [id, session] of sessions.entries()) {
    if (String(session?.shopId || "") !== targetShopId) continue;

    sessions.delete(id);
    discarded += 1;

    if (!session?.filePath) continue;
    try {
      await fs.unlink(session.filePath);
    } catch (error) {
      if (error?.code !== "ENOENT") errors.push(error?.code || "UNKNOWN");
    }
  }

  return { discarded, errors };
}
