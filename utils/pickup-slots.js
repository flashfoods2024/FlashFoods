// Pickup-slot logic.
//
// A shop may configure a daily pickup window (start/end). Students choose a
// slot instead of a free-form time, and capacity is enforced atomically
// through the PickupSlotBooking ledger so a slot can never be overbooked.
//
// The configured `durationMinutes` is the shop's "Preparation Time (minutes)"
// — the fallback lead time before a pickup can occur. An order's lead is the
// maximum effective preparation time of its items (utils/prep-time.js). The
// earliest valid pickup is `max(now + lead, window start)`; the first slot
// starts exactly there and later slots follow at `duration`-minute steps
// (see `generateSlotInstants`). The same value is also the slot width.
//
// All wall-clock times are IST (Asia/Kolkata), matching the rest of the app.

import { PickupSlotBooking } from "../models/PickupSlotBooking.js";
import {
  DEFAULT_PREP_TIME_MINUTES,
  normalizePrepTimeMinutes,
} from "./prep-time.js";
import {
  formatTimeLabel,
  istMinutesOfDay,
  parseTimeToMinutes,
  normalizeTime,
  isWithinOperatingHours,
} from "./shop-hours.js";
import { findCategoryTiming } from "./category-timings.js";
import { validatePickupTime } from "./time.js";

const IST_OFFSET_MS = 330 * 60 * 1000;

const MIN_DURATION = 5;
const MAX_DURATION = 240;
const MIN_CAPACITY = 1;
const MAX_CAPACITY = 500;
// ponytail: daysAhead removed from F04; stored Shop.pickupSlots.daysAhead (if
// present on old documents) is ignored, never read. DB field kept so no
// migration is needed.

function isEnabledFlag(value) {
  return value === true || value === "true" || value === "on" || value === "1" || value === 1;
}

// Validate the vendor/admin slot settings form.
// Returns { ok: true, settings } or { ok: false, error }.
export function validatePickupSlotSettings(raw = {}) {
  const enabled = isEnabledFlag(raw.enabled);

  if (!enabled) {
    // Best-effort: retain any valid values the caller submitted, otherwise the
    // schema defaults apply when the subdocument is replaced.
    const settings = { enabled: false };
    const start = normalizeTime(String(raw.startTime ?? ""));
    if (start !== null) settings.startTime = start;
    const end = normalizeTime(String(raw.endTime ?? ""));
    if (end !== null) settings.endTime = end;
    const duration = Number(raw.durationMinutes);
    if (Number.isInteger(duration) && duration >= MIN_DURATION && duration <= MAX_DURATION) {
      settings.durationMinutes = duration;
    }
    const capacity = Number(raw.capacity);
    if (Number.isInteger(capacity) && capacity >= MIN_CAPACITY && capacity <= MAX_CAPACITY) {
      settings.capacity = capacity;
    }
    return { ok: true, settings };
  }

  const start = normalizeTime(String(raw.startTime ?? ""));
  if (start === null) {
    return { ok: false, error: "Slot start time must be a valid time (HH:MM)." };
  }
  const end = normalizeTime(String(raw.endTime ?? ""));
  if (end === null) {
    return { ok: false, error: "Slot end time must be a valid time (HH:MM)." };
  }
  const startMinutes = parseTimeToMinutes(start);
  const endMinutes = parseTimeToMinutes(end);
  if (endMinutes <= startMinutes) {
    return { ok: false, error: "Slot end time must be after the slot start time." };
  }

  const duration = Number(raw.durationMinutes);
  if (!Number.isInteger(duration) || duration < MIN_DURATION || duration > MAX_DURATION) {
    return {
      ok: false,
      error: `Preparation time must be between ${MIN_DURATION} and ${MAX_DURATION} minutes.`,
    };
  }
  if (endMinutes - startMinutes < duration) {
    return { ok: false, error: "The slot window must be at least one slot long." };
  }

  const capacity = Number(raw.capacity);
  if (!Number.isInteger(capacity) || capacity < MIN_CAPACITY || capacity > MAX_CAPACITY) {
    return {
      ok: false,
      error: `Slot capacity must be between ${MIN_CAPACITY} and ${MAX_CAPACITY}.`,
    };
  }

  return {
    ok: true,
    settings: {
      enabled: true,
      startTime: start,
      endTime: end,
      durationMinutes: duration,
      capacity,
    },
  };
}

function istDateParts(now) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth(),
    d: shifted.getUTCDate(),
  };
}

function istWallTimeToDate(y, m, d, minutes) {
  return new Date(
    Date.UTC(y, m, d, Math.floor(minutes / 60), minutes % 60) - IST_OFFSET_MS,
  );
}

// Generate today's concrete slot instants (IST).
//
// earliestPickup = max(now + effective preparation time, window start). The
// first slot starts EXACTLY at earliestPickup — it is never rounded forward to
// the old window-start grid — and later slots follow at `duration`-minute
// steps. A
// slot is emitted only when its full interval fits inside the window
// (`start + duration <= window end`), so past slots never appear.
export function generateSlotInstants(
  settings,
  now = new Date(),
  prepMinutes = null,
) {
  if (!settings || settings.enabled !== true) return [];

  const startMinutes = parseTimeToMinutes(settings.startTime);
  const endMinutes = parseTimeToMinutes(settings.endTime);
  const duration = Number(settings.durationMinutes);
  if (
    startMinutes === null ||
    endMinutes === null ||
    !Number.isInteger(duration) ||
    duration <= 0 ||
    endMinutes <= startMinutes
  ) {
    return [];
  }

  const stepMs = duration * 60 * 1000;
  // The lead is the order's effective preparation time; the slot width itself
  // stays `duration`. Omitting the override keeps the historical rule.
  const leadMinutes = normalizePrepTimeMinutes(prepMinutes) ?? duration;
  const leadMs = leadMinutes * 60 * 1000;
  const { y, m, d } = istDateParts(now);
  const windowStartMs = istWallTimeToDate(y, m, d, startMinutes).getTime();
  const windowEndMs = istWallTimeToDate(y, m, d, endMinutes).getTime();
  // ponytail: ceil to the whole minute so every student viewing within the
  // same minute sees the identical lattice (shared capacity buckets) and a
  // displayed slot stays bookable for checkout. Never rounded to the old
  // window-start grid; prep is only ever rounded UP, never cut short.
  const earliestMs =
    Math.ceil(Math.max(now.getTime() + leadMs, windowStartMs) / 60000) * 60000;
  const out = [];

  for (let s = earliestMs; s + stepMs <= windowEndMs; s += stepMs) {
    out.push({ start: new Date(s), end: new Date(s + stepMs) });
  }

  return out;
}

export function formatSlotLabel(start, end, now = new Date()) {
  const timeOpts = {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  };
  const startLabel = new Date(start).toLocaleTimeString("en-IN", timeOpts);
  const endLabel = new Date(end).toLocaleTimeString("en-IN", timeOpts);
  const sameIstDay =
    new Date(start).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) ===
    new Date(now).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
  const dayPrefix = sameIstDay
    ? ""
    : `${new Date(start).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short" })} `;
  return `${dayPrefix}${startLabel} – ${endLabel}`;
}

const EMPTY_PICKUP_WINDOW_MESSAGE = "No pickup time available today for these items.";
const CONFLICT_PICKUP_WINDOW_MESSAGE =
  "These items can't share a pickup time — remove one.";

function timingMinutes(timing) {
  const start =
    typeof timing?.start === "number" && Number.isFinite(timing.start)
      ? timing.start
      : parseTimeToMinutes(timing?.startTime);
  const end =
    typeof timing?.end === "number" && Number.isFinite(timing.end)
      ? timing.end
      : parseTimeToMinutes(timing?.endTime);
  if (start === null || end === null || start === end) return null;
  return { start, end };
}

// Today's IST minute intervals for one category timing. Past-midnight
// windows split into [0, end) and [start, 1440).
export function getCategoryTimingIntervals(timing) {
  const minutes = timingMinutes(timing);
  if (!minutes) return [];
  const { start, end } = minutes;
  if (start < end) return [{ start, end }];
  const intervals = [];
  if (end > 0) intervals.push({ start: 0, end });
  intervals.push({ start, end: 1440 });
  return intervals;
}

function categoryTimingList(categoryTimings, categories) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(categories) ? categories : [categories]) {
    const key = String(raw ?? "").trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const timing = findCategoryTiming(categoryTimings, raw);
    if (timing && getCategoryTimingIntervals(timing).length) out.push(timing);
  }
  return out;
}

function timingLabel(timing) {
  return `${formatTimeLabel(timing.startTime)} – ${formatTimeLabel(timing.endTime)}`;
}

// Intersect every timed category window present in the cart on today's IST
// timeline. Untimed/invalid categories impose no constraint.
export function intersectCategoryPickupWindows(categoryTimings, categories = []) {
  const timings = categoryTimingList(categoryTimings, categories);
  if (!timings.length) {
    return { intervals: [{ start: 0, end: 1440 }], conflict: false, timings: [] };
  }
  let intervals = [{ start: 0, end: 1440 }];
  for (const timing of timings) {
    const timingIntervals = getCategoryTimingIntervals(timing);
    const next = [];
    for (const current of intervals) {
      for (const candidate of timingIntervals) {
        const start = Math.max(current.start, candidate.start);
        const end = Math.min(current.end, candidate.end);
        if (start < end) next.push({ start, end });
      }
    }
    next.sort((a, b) => a.start - b.start || a.end - b.end);
    intervals = next;
    if (!intervals.length) break;
  }
  return {
    intervals,
    conflict: timings.length >= 2 && intervals.length === 0,
    timings,
  };
}

function slotMinuteRange(slot) {
  const startValue = slot?.start ?? slot?.startIso;
  const endValue = slot?.end ?? slot?.endIso;
  if (startValue == null || endValue == null) return null;
  const startDate = startValue instanceof Date ? startValue : new Date(startValue);
  const endDate = endValue instanceof Date ? endValue : new Date(endValue);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return null;
  const start = istMinutesOfDay(startDate);
  let end = istMinutesOfDay(endDate);
  if (end <= start) end += 1440;
  return { start, end };
}

// Filter a shop's slot list to slots fully inside every timed category window
// present in the cart (full-slot containment, half-open timing windows).
export function filterPickupSlotsByCategoryWindows(slots, categoryTimings, categories = []) {
  const intersection = intersectCategoryPickupWindows(categoryTimings, categories);
  if (intersection.conflict) {
    return { slots: [], conflict: true, message: CONFLICT_PICKUP_WINDOW_MESSAGE };
  }
  const list = Array.isArray(slots) ? slots : [];
  if (!intersection.timings.length) {
    return { slots: list, conflict: false, message: "" };
  }
  const filtered = list.filter((slot) => {
    const range = slotMinuteRange(slot);
    if (!range) return false;
    return intersection.intervals.some(
      (interval) => range.start >= interval.start && range.end <= interval.end,
    );
  });
  if (!filtered.length) {
    return { slots: [], conflict: false, message: EMPTY_PICKUP_WINDOW_MESSAGE };
  }
  return { slots: filtered, conflict: false, message: "" };
}

export function isPickupTimeWithinCategoryWindows(pickupTime, categoryTimings, categories = []) {
  const intersection = intersectCategoryPickupWindows(categoryTimings, categories);
  if (intersection.conflict) {
    return { ok: false, conflict: true, error: CONFLICT_PICKUP_WINDOW_MESSAGE };
  }
  if (!intersection.timings.length) return { ok: true, conflict: false };
  const target = pickupTime instanceof Date ? pickupTime : new Date(pickupTime);
  if (Number.isNaN(target.getTime())) {
    return { ok: false, conflict: false, error: "Please choose a valid pickup time." };
  }
  const minutes = istMinutesOfDay(target);
  const within = intersection.intervals.some(
    (interval) => minutes >= interval.start && minutes < interval.end,
  );
  if (!within) {
    return {
      ok: false,
      conflict: false,
      error: `Pickup time must be within the pickup window (${intersection.timings
        .map(timingLabel)
        .join(", ")}).`,
    };
  }
  return { ok: true, conflict: false };
}

export function isPickupSlotWithinCategoryWindows(slot, categoryTimings, categories = []) {
  const intersection = intersectCategoryPickupWindows(categoryTimings, categories);
  if (intersection.conflict) {
    return { ok: false, conflict: true, error: CONFLICT_PICKUP_WINDOW_MESSAGE };
  }
  if (!intersection.timings.length) return { ok: true, conflict: false };
  const range = slotMinuteRange(slot);
  if (!range) {
    return { ok: false, conflict: false, error: "Please choose a valid pickup slot." };
  }
  const within = intersection.intervals.some(
    (interval) => range.start >= interval.start && range.end <= interval.end,
  );
  if (!within) {
    return {
      ok: false,
      conflict: false,
      error: `${EMPTY_PICKUP_WINDOW_MESSAGE} Pickup windows: ${intersection.timings
        .map(timingLabel)
        .join(", ")}.`,
    };
  }
  return { ok: true, conflict: false };
}

// Ensure the ledger document exists, tolerating the benign upsert race.
async function ensureBookingDoc(shopId, slotStart) {
  try {
    await PickupSlotBooking.updateOne(
      { shop: shopId, slotStart },
      { $setOnInsert: { booked: 0 } },
      { upsert: true },
    );
  } catch (err) {
    // 11000 = another concurrent request created it first; harmless.
    if (err?.code !== 11000) throw err;
  }
}

// Atomically take one place in a slot. Returns { ok } or { ok:false, error }.
export async function reserveSlot(shopId, slotStart, capacity) {
  await ensureBookingDoc(shopId, slotStart);

  const updated = await PickupSlotBooking.findOneAndUpdate(
    { shop: shopId, slotStart, booked: { $lt: capacity } },
    { $inc: { booked: 1 } },
    { new: true },
  );

  if (!updated) {
    return {
      ok: false,
      error: "That pickup slot is full. Please choose another slot.",
    };
  }
  return { ok: true };
}

// Return a previously reserved place. Safe to call redundantly — it will never
// drive `booked` below zero.
export async function releaseSlot(shopId, slotStart) {
  if (!shopId || !slotStart) return;
  await PickupSlotBooking.updateOne(
    { shop: shopId, slotStart, booked: { $gt: 0 } },
    { $inc: { booked: -1 } },
  );
}

// Resolve a submitted value to a valid pickup slot. Validated structurally
// (same IST day, full interval inside the window, preparation time met,
// operating hours) instead of exact-matching a regenerated lattice, because
// the lattice anchor moves with `now` — exact-matching would reject honestly
// displayed slots seconds after the cart page rendered them.
const RESOLVE_SKEW_MS = 60 * 1000; // clock/round-trip tolerance, << prep range
export function resolvePickupSlot(
  shop,
  value,
  now = new Date(),
  prepMinutes = null,
) {
  const settings = shop?.pickupSlots;
  if (!settings || settings.enabled !== true) {
    return { ok: false, error: "This shop does not use pickup slots." };
  }
  const duration = Number(settings.durationMinutes);
  if (!Number.isInteger(duration) || duration <= 0) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  const target = new Date(value);
  const t = target.getTime();
  if (Number.isNaN(t)) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  const startMinutes = parseTimeToMinutes(settings.startTime);
  const endMinutes = parseTimeToMinutes(settings.endTime);
  if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  // Today-only: the slot must fall on the same IST day as `now`.
  const { y, m, d } = istDateParts(now);
  const tp = istDateParts(target);
  if (tp.y !== y || tp.m !== m || tp.d !== d) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  const stepMs = duration * 60 * 1000;
  const leadMinutes = normalizePrepTimeMinutes(prepMinutes) ?? duration;
  const leadMs = leadMinutes * 60 * 1000;
  const windowStartMs = istWallTimeToDate(y, m, d, startMinutes).getTime();
  const windowEndMs = istWallTimeToDate(y, m, d, endMinutes).getTime();
  if (t < windowStartMs || t + stepMs > windowEndMs) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  // Preparation time: reject a slot that starts before now + effective prep.
  if (t < now.getTime() + leadMs - RESOLVE_SKEW_MS) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  if (!isWithinOperatingHours(shop, target)) {
    return { ok: false, error: "Please choose a valid pickup slot." };
  }
  return { ok: true, slot: { start: target, end: new Date(t + stepMs) } };
}

// Validate + reserve in one step for order creation.
//
// For shops without slots this preserves the existing free-form pickup-time
// validation exactly (no reservation is taken).
export async function reservePickupSlot(
  shop,
  rawValue,
  now = new Date(),
  prepMinutes = null,
  options = {},
) {
  const settings = shop?.pickupSlots;
  const categoryTimings = Array.isArray(options?.categoryTimings)
    ? options.categoryTimings
    : [];
  const categories = Array.isArray(options?.categories) ? options.categories : [];

  if (!settings || settings.enabled !== true) {
    const validation = validatePickupTime(rawValue);
    if (!validation.valid) return { ok: false, error: validation.error };
    // Free-form pickup is still unrestricted in choice, but the order cannot be
    // ready before its effective preparation time. An empty value stays
    // unrestricted, preserving the existing behaviour.
    const leadMinutes =
      normalizePrepTimeMinutes(prepMinutes) ??
      normalizePrepTimeMinutes(settings?.durationMinutes) ??
      DEFAULT_PREP_TIME_MINUTES;
    if (
      validation.date &&
      validation.date.getTime() <
        now.getTime() + leadMinutes * 60 * 1000 - RESOLVE_SKEW_MS
    ) {
      return {
        ok: false,
        error: `Pickup time must be at least ${leadMinutes} minutes from now.`,
      };
    }
    if (categoryTimings.length && categories.length) {
      const windowCheck = isPickupTimeWithinCategoryWindows(
        validation.date || null,
        categoryTimings,
        categories,
      );
      if (!windowCheck.ok) {
        return {
          ok: false,
          code: "CATEGORY_WINDOW",
          conflict: windowCheck.conflict === true,
          error: windowCheck.error,
        };
      }
    }
    return { ok: true, date: validation.date || null, reserved: false };
  }

  const resolved = resolvePickupSlot(shop, rawValue, now, prepMinutes);
  if (!resolved.ok) return { ok: false, error: resolved.error };

  if (categoryTimings.length && categories.length) {
    const windowCheck = isPickupSlotWithinCategoryWindows(
      resolved.slot,
      categoryTimings,
      categories,
    );
    if (!windowCheck.ok) {
      return {
        ok: false,
        code: "CATEGORY_WINDOW",
        conflict: windowCheck.conflict === true,
        error: windowCheck.error,
      };
    }
  }

  const reserved = await reserveSlot(shop._id, resolved.slot.start, settings.capacity);
  if (!reserved.ok) return { ok: false, error: reserved.error };

  return {
    ok: true,
    date: resolved.slot.start,
    reserved: true,
    slotStart: resolved.slot.start,
  };
}

// Slot list with live remaining capacity, for the student-facing UI.
export async function getSlotAvailability(
  shop,
  now = new Date(),
  prepMinutes = null,
) {
  const settings = shop?.pickupSlots;
  if (!settings || settings.enabled !== true) {
    return { enabled: false, slots: [] };
  }

  // A slot is only offered when it also falls inside the shop's operating
  // hours (when those are configured) — an "outside-hours" slot is never valid.
  const instants = generateSlotInstants(settings, now, prepMinutes).filter((slot) =>
    isWithinOperatingHours(shop, slot.start),
  );
  const capacity = Number(settings.capacity);
  const bookings = await PickupSlotBooking.find({
    shop: shop._id,
    slotStart: { $in: instants.map((slot) => slot.start) },
  }).lean();
  const bookedByStart = new Map(
    bookings.map((row) => [row.slotStart.getTime(), row.booked || 0]),
  );

  return {
    enabled: true,
    capacity,
    slots: instants.map((slot) => {
      const booked = bookedByStart.get(slot.start.getTime()) || 0;
      const remaining = Math.max(0, capacity - booked);
      return {
        start: slot.start,
        startIso: slot.start.toISOString(),
        endIso: slot.end.toISOString(),
        label: formatSlotLabel(slot.start, slot.end, now),
        capacity,
        booked,
        remaining,
        available: remaining > 0,
      };
    }),
  };
}
