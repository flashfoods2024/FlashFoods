import { DailyOrderCounter } from "../models/DailyOrderCounter.js";
import { businessDateFor } from "./inventory-reset.js";

// Single source of truth for the numbering business date. The timezone is a
// literal: per-vendor daily numbers are always cut on Asia/Kolkata midnights,
// never on a per-shop setting, so two shops can never disagree about "today".
export const DAILY_NUMBER_TIME_ZONE = "Asia/Kolkata";

/** YYYY-MM-DD calendar date in Asia/Kolkata. */
export function dailyBusinessDateFor(date = new Date()) {
  return businessDateFor(date, DAILY_NUMBER_TIME_ZONE);
}

/**
 * Display form: 1-999 zero-padded to three digits, expanding naturally past
 * 999 (1000, 10000, …). Never truncate: every allocated number must resolve
 * in the vendor verification input.
 */
export function formatDailyNumber(n) {
  const value = Number(n);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  if (value < 1000) return String(value).padStart(3, "0");
  return String(value);
}

const MAX_ALLOCATE_ATTEMPTS = 3;

/**
 * Atomically allocate the next daily number for a shop. A single
 * findOneAndUpdate($inc) is the cross-process and cross-instance guard — no
 * lock, no transaction (works on standalone and replica-set topologies).
 * Concurrent first-time upserts race to insert; the E11000 loser retries the
 * increment, which then hits the existing document. Only duplicate-key races
 * are retried; every other failure propagates.
 */
export async function allocateDailyNumber({ shopId, businessDate } = {}) {
  const date = String(businessDate || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("allocateDailyNumber requires a YYYY-MM-DD businessDate.");
  }
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ALLOCATE_ATTEMPTS; attempt += 1) {
    try {
      const counter = await DailyOrderCounter.findOneAndUpdate(
        { shop: shopId, businessDate: date },
        { $inc: { seq: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      );
      if (!counter) throw new Error("Daily counter allocation failed.");
      return Number(counter.seq);
    } catch (error) {
      lastError = error;
      if (String(error?.code) === "11000" && attempt < MAX_ALLOCATE_ATTEMPTS) continue;
      throw error;
    }
  }
  throw lastError;
}
