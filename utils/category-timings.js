// Per-shop category time windows.
//
// A shop may restrict a menu category (for example "Breakfast") to one daily
// window. Times are "HH:MM" strings interpreted in IST, the same convention as
// shop operating hours. An empty list means no restriction, and an unknown or
// invalid window is treated as "no restriction" so a data problem never hides
// the whole menu.
import {
  formatTimeLabel,
  istMinutesOfDay,
  normalizeTime,
  parseTimeToMinutes,
} from "./shop-hours.js";

export const MAX_CATEGORY_TIMINGS = 20;

function categoryKey(value) {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * Validate submitted category timings.
 *
 * Accepts an array of `{ category, startTime, endTime }` rows. Fully blank rows
 * are ignored (that is how a vendor deletes a timing). Returns
 * `{ ok: true, timings }` with canonical "HH:MM" values, or
 * `{ ok: false, error }` with a user-facing message.
 */
export function normalizeCategoryTimings(input = []) {
  if (!Array.isArray(input)) {
    return { ok: false, error: "Category timings must be a list." };
  }

  const timings = [];
  const seen = new Set();

  for (const row of input) {
    const category = String(row?.category ?? "").trim();
    const rawStart = String(row?.startTime ?? "").trim();
    const rawEnd = String(row?.endTime ?? "").trim();

    // A row with no category and no times is an empty form slot.
    if (!category && !rawStart && !rawEnd) continue;

    if (!category) {
      return { ok: false, error: "Every category timing needs a category name." };
    }
    if (!rawStart || !rawEnd) {
      return {
        ok: false,
        error: `"${category}": both start and end times are required.`,
      };
    }
    const startTime = normalizeTime(rawStart);
    if (startTime === null) {
      return {
        ok: false,
        error: `"${category}": start time must be a valid time (HH:MM).`,
      };
    }
    const endTime = normalizeTime(rawEnd);
    if (endTime === null) {
      return {
        ok: false,
        error: `"${category}": end time must be a valid time (HH:MM).`,
      };
    }
    if (startTime === endTime) {
      return {
        ok: false,
        error: `"${category}": start and end time cannot be the same.`,
      };
    }

    const key = categoryKey(category);
    if (seen.has(key)) {
      return {
        ok: false,
        error: `"${category}" has more than one timing. Keep one row per category.`,
      };
    }
    seen.add(key);
    timings.push({ category, startTime, endTime });
  }

  if (timings.length > MAX_CATEGORY_TIMINGS) {
    return {
      ok: false,
      error: `Use at most ${MAX_CATEGORY_TIMINGS} category timings.`,
    };
  }

  return { ok: true, timings };
}

/**
 * Find the timing for a category (case-insensitive, trimmed). Returns
 * `{ category, startTime, endTime, start, end }` in minutes, or null when the
 * category has no usable timing.
 */
export function findCategoryTiming(categoryTimings, category) {
  const key = categoryKey(category);
  if (!key) return null;
  for (const timing of Array.isArray(categoryTimings) ? categoryTimings : []) {
    if (categoryKey(timing?.category) !== key) continue;
    const start = parseTimeToMinutes(timing.startTime);
    const end = parseTimeToMinutes(timing.endTime);
    if (start === null || end === null || start === end) return null;
    return {
      category: String(timing.category).trim(),
      startTime: normalizeTime(timing.startTime),
      endTime: normalizeTime(timing.endTime),
      start,
      end,
    };
  }
  return null;
}

/**
 * Where is `now` relative to a daily timing window?
 *
 * Same-day (`start < end`): `before` before start, `open` in
 * `[start, end)`, `closed` at/after end. Past-midnight (`start > end`):
 * `open` in `[start, 1440) ∪ [0, end)`; the gap `[end, start)` is split at its
 * midpoint — first half `closed`, second half `before`. Invalid/missing
 * timing returns `none` (never restricts).
 */
export function categoryTimingState(timing, now = new Date()) {
  if (!timing) return "none";
  const start =
    typeof timing.start === "number" && Number.isFinite(timing.start)
      ? timing.start
      : parseTimeToMinutes(timing.startTime);
  const end =
    typeof timing.end === "number" && Number.isFinite(timing.end)
      ? timing.end
      : parseTimeToMinutes(timing.endTime);
  if (start === null || end === null || start === end) return "none";
  const minutes = istMinutesOfDay(now);
  if (start < end) {
    if (minutes < start) return "before";
    if (minutes < end) return "open";
    return "closed";
  }
  if (minutes >= start || minutes < end) return "open";
  const midpoint = end + (start - end) / 2;
  return minutes < midpoint ? "closed" : "before";
}

/**
 * Is `now` inside a timing window?
 *
 * `start < end` is a same-day window (inclusive start, exclusive end);
 * `start > end` spans midnight. A missing or invalid timing never restricts.
 */
export function isWithinCategoryWindow(timing, now = new Date()) {
  if (!timing || timing.start == null || timing.end == null) return true;
  const minutes = istMinutesOfDay(now);
  if (timing.start < timing.end) return minutes >= timing.start && minutes < timing.end;
  return minutes >= timing.start || minutes < timing.end;
}

/**
 * View/API summary for one category, or null when the category is untimed.
 * `state` drives availability (`closed` only); `label` is for the student
 * pickup chip ("12:00 PM – 3:00 PM").
 */
export function getCategoryWindow(categoryTimings, category, now = new Date()) {
  const timing = findCategoryTiming(categoryTimings, category);
  if (!timing) return null;
  return {
    category: timing.category,
    startTime: timing.startTime,
    endTime: timing.endTime,
    state: categoryTimingState(timing, now),
    label: `${formatTimeLabel(timing.startTime)} – ${formatTimeLabel(timing.endTime)}`,
  };
}
