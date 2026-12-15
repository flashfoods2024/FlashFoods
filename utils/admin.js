const IST_OFFSET_MINUTES = 330;

// The Date is an absolute instant, so its IST wall-clock parts are always
// computed from UTC + the fixed IST offset. Deriving them through the host's
// own timezone offset (as this used to) silently shifted every boundary by the
// server's UTC offset, which broke IST day/week/month math on any non-UTC host.
function toIstDateParts(date = new Date()) {
  const istMs = date.getTime() + IST_OFFSET_MINUTES * 60000;
  const ist = new Date(istMs);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth(),
    day: ist.getUTCDate(),
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes(),
    second: ist.getUTCSeconds(),
  };
}

function fromIstParts(parts) {
  const utcMs = Date.UTC(
    parts.year,
    parts.month,
    parts.day,
    parts.hour || 0,
    parts.minute || 0,
    parts.second || 0,
    parts.millisecond || 0,
  );
  return new Date(utcMs - IST_OFFSET_MINUTES * 60000);
}

export function startOfIstDay(date = new Date()) {
  const parts = toIstDateParts(date);
  return fromIstParts({
    year: parts.year,
    month: parts.month,
    day: parts.day,
  });
}

export function startOfIstWeek(date = new Date()) {
  const parts = toIstDateParts(date);
  const start = fromIstParts({
    year: parts.year,
    month: parts.month,
    day: parts.day,
  });
  const istDay = new Date(start.getTime() + IST_OFFSET_MINUTES * 60000).getUTCDay();
  const diff = (istDay + 6) % 7;
  start.setUTCDate(start.getUTCDate() - diff);
  return start;
}

export function startOfIstMonth(date = new Date()) {
  const parts = toIstDateParts(date);
  return fromIstParts({
    year: parts.year,
    month: parts.month,
    day: 1,
  });
}

export function normalizeQuery(value) {
  return String(value || "").trim();
}

export function formatOrderStatus(status) {
  const labels = {
    pending_payment: "Pending payment",
    paid: "Paid / Preparing",
    accepted: "Accepted",
    ready_for_pickup: "Ready for pickup",
    out_for_delivery: "Out for delivery",
    completed: "Completed",
    cancelled: "Cancelled",
  };

  return labels[status] || status || "Unknown";
}

export function formatBooleanStatus(value, trueLabel = "Enabled", falseLabel = "Disabled") {
  return value ? trueLabel : falseLabel;
}

// A failed attempt is recorded in `paymentAttempts`, and the previous
// `payment.failed` handler also wrote that payment id into `paymentNote`. Such a
// note is not evidence of a capture, so it must never be labelled "Captured".
function failedAttemptPaymentIds(order) {
  const attempts = Array.isArray(order?.paymentAttempts) ? order.paymentAttempts : [];
  return new Set(
    attempts
      .filter((attempt) => attempt && String(attempt.status || "") === "failed")
      .map((attempt) => String(attempt.paymentId || ""))
      .filter(Boolean),
  );
}

export function hasCapturedPaymentReference(order) {
  const note = String(order?.paymentNote || "");
  if (!note || note === "mock") return false;
  return !failedAttemptPaymentIds(order).has(note);
}

export function paymentStatusLabel(order) {
  if (order?.status === "cancelled") {
    return order.refundStatus === "completed" ? "Refunded" : "Cancelled";
  }
  if (order?.status === "pending_payment") return "Pending";
  if (hasCapturedPaymentReference(order)) return "Captured";
  return "Paid";
}

export function paymentReference(order) {
  const transactionId = String(order?.transactionId || "");
  if (transactionId) return transactionId;
  const note = String(order?.paymentNote || "");
  if (note && failedAttemptPaymentIds(order).has(note)) return "Not available";
  return note || "Not available";
}
