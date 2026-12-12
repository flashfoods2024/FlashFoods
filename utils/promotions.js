// Validation and scheduling helpers for the promotional carousel.
//
// Promotions are platform-wide. Windows are read and written as IST wall-clock
// values so an admin in India never has to think about the server timezone.

const IST_OFFSET_MINUTES = 330;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function toIstParts(date) {
  const ist = new Date(date.getTime() + IST_OFFSET_MINUTES * 60000);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes(),
  };
}

function padded(value) {
  return String(value).padStart(2, "0");
}

/** Parse a `datetime-local` value ("YYYY-MM-DDTHH:MM") as IST. */
export function parseIstDateTimeInput(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute) - IST_OFFSET_MINUTES * 60000;
  const parsed = new Date(utcMs);
  // Reject impossible dates such as 31 February instead of silently rolling over.
  const roundTrip = toIstParts(parsed);
  if (
    roundTrip.year !== year ||
    roundTrip.month !== month ||
    roundTrip.day !== day ||
    roundTrip.hour !== hour ||
    roundTrip.minute !== minute
  ) {
    return null;
  }
  return parsed;
}

/** Format a Date for a `datetime-local` input in IST. */
export function formatIstDateTimeInput(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = toIstParts(date);
  return `${parts.year}-${padded(parts.month)}-${padded(parts.day)}T${padded(parts.hour)}:${padded(parts.minute)}`;
}

/** Human label for a Date in IST, e.g. "12 Dec 2026, 9:00 PM". */
export function formatIstDateTimeLabel(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = toIstParts(date);
  const suffix = parts.hour >= 12 ? "PM" : "AM";
  const hour12 = parts.hour % 12 || 12;
  return `${parts.day} ${MONTHS[parts.month - 1]} ${parts.year}, ${hour12}:${padded(parts.minute)} ${suffix}`;
}

/** True when a stored link can be used as a redirect target. */
export function isSafePromotionLink(value) {
  const raw = String(value || "").trim();
  if (!raw) return true;
  if (raw.startsWith("/") && !raw.startsWith("//")) return true;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Fallback-protected redirect target for the click endpoint. */
export function safePromotionLink(value, fallback = "/shops") {
  return isSafePromotionLink(value) ? String(value || "").trim() || fallback : fallback;
}

function readDateField(value, label) {
  const raw = String(value || "").trim();
  if (!raw) return { ok: true, value: null };
  const date = parseIstDateTimeInput(raw);
  if (!date) return { ok: false, error: `${label} must be a valid date and time.` };
  return { ok: true, value: date };
}

/**
 * Validate an admin promotion form.
 * Returns `{ ok: true, value }` with trimmed, typed values or `{ ok: false, error }`.
 */
export function normalizePromotionInput(body = {}) {
  const title = String(body.title || "").trim();
  if (!title) return { ok: false, error: "Title is required." };
  if (title.length > 120) return { ok: false, error: "Title must be 120 characters or fewer." };

  const subtitle = String(body.subtitle || "").trim();
  if (subtitle.length > 160) {
    return { ok: false, error: "Subtitle must be 160 characters or fewer." };
  }

  const linkUrl = String(body.linkUrl || "").trim();
  if (!isSafePromotionLink(linkUrl)) {
    return {
      ok: false,
      error: "Link must be a path like /shops or a full http(s) URL.",
    };
  }

  const ctaLabel = String(body.ctaLabel || "").trim() || "Order now";
  if (ctaLabel.length > 40) {
    return { ok: false, error: "Button label must be 40 characters or fewer." };
  }

  const sortRaw = String(body.sortOrder ?? "").trim();
  const sortOrder = sortRaw === "" ? 0 : Number(sortRaw);
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 999) {
    return { ok: false, error: "Display order must be a whole number from 0 to 999." };
  }

  // A checkbox submits nothing when unchecked, so absence means "off".
  const activeRaw = String(body.isActive ?? "").trim().toLowerCase();
  const isActive = ["true", "on", "1", "yes"].includes(activeRaw);

  const starts = readDateField(body.startsAt, "Start time");
  if (!starts.ok) return starts;
  const ends = readDateField(body.endsAt, "End time");
  if (!ends.ok) return ends;
  if (starts.value && ends.value && ends.value <= starts.value) {
    return { ok: false, error: "End time must be after the start time." };
  }

  return {
    ok: true,
    value: {
      title,
      subtitle,
      linkUrl,
      ctaLabel,
      sortOrder,
      isActive,
      startsAt: starts.value,
      endsAt: ends.value,
    },
  };
}

/** Mongo filter for promotions that are live at `now`. */
export function activePromotionQuery(now = new Date()) {
  return {
    isActive: true,
    $and: [
      { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] },
    ],
  };
}

/** Mirror of `activePromotionQuery` for an already-loaded document. */
export function isPromotionLive(promo, now = new Date()) {
  if (!promo || promo.isActive !== true) return false;
  if (promo.startsAt && new Date(promo.startsAt) > now) return false;
  if (promo.endsAt && new Date(promo.endsAt) <= now) return false;
  return true;
}

/** Short scheduling description for the admin list. */
export function describePromotionWindow(promo) {
  if (!promo?.startsAt && !promo?.endsAt) return "No schedule";
  if (promo.startsAt && promo.endsAt) {
    return `${formatIstDateTimeLabel(promo.startsAt)} - ${formatIstDateTimeLabel(promo.endsAt)}`;
  }
  if (promo.startsAt) return `From ${formatIstDateTimeLabel(promo.startsAt)}`;
  return `Until ${formatIstDateTimeLabel(promo.endsAt)}`;
}
