// Structured payment-lifecycle logging.
//
// Every payment path (browser verification, webhook, reconciliation) emits one
// JSON line per step through this helper. Only an allowlist of fields is
// serialised, so a gateway payload, a request body or a credential can never
// leak into the logs by accident.
//
// Never add credential fields here: no key ids, no secrets, no signatures.

const ALLOWED_FIELDS = [
  "source",
  "orderId",
  "razorpayOrderId",
  "razorpayPaymentId",
  "webhookEventId",
  "attempt",
  "statusBefore",
  "statusAfter",
  "outcome",
  "reason",
  "amountPaise",
  "expectedPaise",
  "refundStatus",
  "refundId",
  "error",
];

function sanitize(value) {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return String(value?.message || value);
  return value;
}

/**
 * Emit one structured payment log line.
 *
 * @param {string} event short snake_case event name
 * @param {object} fields allowlisted context fields
 * @param {"info"|"error"} level error lines go to console.error
 */
export function paymentLog(event, fields = {}, level = "info") {
  const record = { event, at: new Date().toISOString() };
  for (const key of ALLOWED_FIELDS) {
    const value = sanitize(fields[key]);
    if (value !== undefined && value !== "") record[key] = value;
  }
  const line = JSON.stringify(record);
  if (level === "error") console.error(`[payment] ${line}`);
  else console.log(`[payment] ${line}`);
}
