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
