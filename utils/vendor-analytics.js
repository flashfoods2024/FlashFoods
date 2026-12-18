import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import {
  startOfIstDay,
  startOfIstMonth,
  startOfIstWeek,
} from "./admin.js";
import { validateIndianPhone } from "./phone.js";

// Vendor Profile V2 analytics. Everything here is shop-scoped: callers must
// pass the shop id derived server-side from the authenticated vendor, never a
// value that came from the browser.

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const MAX_CUSTOM_RANGE_DAYS = 366;

export const VENDOR_ANALYTICS_RANGES = ["today", "week", "month", "custom"];
export const BEST_SELLER_LIMIT = 5;
export const VENDOR_NAME_MAX_LENGTH = 80;

// Revenue is denominated in rupees; keep it to paise precision so the display
// layer never shows float noise.
export function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Date helpers (Asia/Kolkata)
// ---------------------------------------------------------------------------

/** End (inclusive) of the IST day that starts at `date`. */
export function endOfIstDay(date) {
  return new Date(new Date(date).getTime() + DAY_MS - 1);
}

/** Start of the IST day after `date`. */
export function startOfNextIstDay(date = new Date()) {
  return startOfIstDay(new Date(new Date(date).getTime() + DAY_MS));
}

/**
 * Parses a `YYYY-MM-DD` calendar date as an IST boundary.
 * Returns a Date (start of day, or end of day when `endOfDay`), or null when
 * the input is not a real calendar date (rejects `2026-02-30`, empty, `abc`).
 */
export function parseIstDate(value, { endOfDay = false } = {}) {
  const raw = value === null || value === undefined ? "" : String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const start = new Date(Date.UTC(year, month - 1, day) - IST_OFFSET_MS);

  // Round-trip check: JavaScript normalises overflow dates (Feb 30 -> Mar 2),
  // so compare the IST calendar date back against the input.
  const ist = new Date(start.getTime() + IST_OFFSET_MS);
  if (
    ist.getUTCFullYear() !== year ||
    ist.getUTCMonth() !== month - 1 ||
    ist.getUTCDate() !== day
  ) {
    return null;
  }

  return endOfDay ? endOfIstDay(start) : start;
}

/** Formats a Date as the IST calendar date `YYYY-MM-DD`. */
export function formatIstDate(date) {
  const ist = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const day = String(ist.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatIstDateLabel(date) {
  return new Date(date).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * Resolves a requested range into inclusive IST bounds.
 * Presets run from the IST boundary up to the end of the current IST day;
 * custom ranges require both dates and must be well formed and ordered.
 * Returns `{ ok: false, error }` for anything the caller should surface
 * (invalid dates, missing dates, reversed range, oversized range) instead of
 * throwing, so the route can answer with a 400 and the UI can show an error
 * state.
 */
export function resolveDateRange({
  range,
  startDate,
  endDate,
  now = new Date(),
} = {}) {
  const key = range === null || range === undefined ? "" : String(range).trim();
  const effective = key || "month";

  if (!VENDOR_ANALYTICS_RANGES.includes(effective)) {
    return { ok: false, error: "Invalid date range." };
  }

  const todayStart = startOfIstDay(now);
  const todayEnd = endOfIstDay(todayStart);

  if (effective === "today") {
    return {
      ok: true,
      range: "today",
      start: todayStart,
      end: todayEnd,
      label: "Today",
    };
  }

  if (effective === "week") {
    return {
      ok: true,
      range: "week",
      start: startOfIstWeek(now),
      end: todayEnd,
      label: "This week",
    };
  }

  if (effective === "month") {
    return {
      ok: true,
      range: "month",
      start: startOfIstMonth(now),
      end: todayEnd,
      label: "This month",
    };
  }

  const hasStart = startDate !== null && startDate !== undefined && String(startDate).trim() !== "";
  const hasEnd = endDate !== null && endDate !== undefined && String(endDate).trim() !== "";
  if (!hasStart || !hasEnd) {
    return { ok: false, error: "Select both a start and an end date." };
  }

  const start = parseIstDate(startDate);
  const end = parseIstDate(endDate, { endOfDay: true });
  if (!start || !end) {
    return { ok: false, error: "Enter valid dates in YYYY-MM-DD format." };
  }

  if (start.getTime() > end.getTime()) {
    return { ok: false, error: "Start date cannot be after the end date." };
  }

  if (end.getTime() - start.getTime() > MAX_CUSTOM_RANGE_DAYS * DAY_MS) {
    return {
      ok: false,
      error: `Date range cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days.`,
    };
  }

  const label =
    formatIstDate(start) === formatIstDate(end)
      ? formatIstDateLabel(start)
      : `${formatIstDateLabel(start)} – ${formatIstDateLabel(end)}`;

  return { ok: true, range: "custom", start, end, label };
}

// ---------------------------------------------------------------------------
// Aggregation pipelines
// ---------------------------------------------------------------------------

function toShopObjectId(shopId) {
  if (shopId instanceof mongoose.Types.ObjectId) return shopId;
  if (!mongoose.isValidObjectId(shopId)) {
    throw new Error("Invalid shop id.");
  }
  return new mongoose.Types.ObjectId(String(shopId));
}

// Only completed orders count as revenue/units, matching the existing admin
// analytics definition of confirmed revenue.
function completedRangeMatch(shopId, start, end) {
  return {
    shop: toShopObjectId(shopId),
    status: "completed",
    createdAt: { $gte: new Date(start), $lte: new Date(end) },
  };
}

/** Totals (orders, revenue) + items sold for one shop over one range. */
export function buildSummaryPipeline(shopId, start, end) {
  return [
    { $match: completedRangeMatch(shopId, start, end) },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              revenue: { $sum: "$total" },
            },
          },
        ],
        items: [
          { $unwind: "$items" },
          { $match: { "items.status": { $ne: "removed" } } },
          { $group: { _id: null, itemsSold: { $sum: "$items.quantity" } } },
        ],
      },
    },
  ];
}

// Shared stages for quantity-based item aggregations: completed orders for
// one shop over one range, removed lines excluded, grouped by exact item name.
function bestSellerStages(shopId, start, end) {
  return [
    { $match: completedRangeMatch(shopId, start, end) },
    { $unwind: "$items" },
    { $match: { "items.status": { $ne: "removed" } } },
    {
      $group: {
        _id: "$items.name",
        quantity: { $sum: "$items.quantity" },
        revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
      },
    },
  ];
}

/** Top N items by quantity sold (removed items excluded). */
export function buildBestSellersPipeline(
  shopId,
  start,
  end,
  limit = BEST_SELLER_LIMIT,
  sort = "quantity",
) {
  const safeLimit = Math.min(Math.max(Number(limit) || BEST_SELLER_LIMIT, 1), 50);
  const byRevenue = sort === "revenue";
  // Default (quantity) order is quantity → revenue → name; the revenue view
  // keeps quantity as the tiebreak so the two rankings stay comparable.
  const sortStage = byRevenue
    ? { revenue: -1, quantity: -1, _id: 1 }
    : { quantity: -1, revenue: -1, _id: 1 };
  return [
    ...bestSellerStages(shopId, start, end),
    { $sort: sortStage },
    { $limit: safeLimit },
    { $project: { _id: 0, name: "$_id", quantity: 1, revenue: 1 } },
  ];
}

/** Full item-name → quantity totals for one shop over one range (no limit). */
export function buildMonthlyBestSellerMapPipeline(shopId, start, end) {
  return [
    ...bestSellerStages(shopId, start, end),
    { $project: { _id: 0, name: "$_id", quantity: 1 } },
  ];
}

/**
 * Ranked best-seller names for one shop over all completed orders.
 * Thin wrapper over `buildBestSellersPipeline` so the student menu reuses
 * the same completed-only, removed-excluded definition as analytics.
 * Never throws: invalid shop ids and aggregation failures yield [].
 */
export async function getShopBestSellerNames(shopId, limit = BEST_SELLER_LIMIT) {
  try {
    const pipeline = buildBestSellersPipeline(shopId, new Date(0), new Date(), limit);
    const rows = await Order.aggregate(pipeline);
    return (Array.isArray(rows) ? rows : [])
      .map((row) => String(row?.name || ""))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Quantity sold per exact item name for completed orders in the current IST
 * calendar month (`startOfIstMonth(now)` through `now` inclusive). Same
 * completed-only, removed-excluded, name-keyed definition as best sellers,
 * without the Top-5 cap. Name matching is exact (existing behavior): a renamed
 * item starts at 0 sales under its new name. Never throws: invalid shop ids
 * and aggregation errors yield an empty Map.
 */
export async function getShopMonthlyBestSellerMap(shopId, now = new Date()) {
  try {
    const start = startOfIstMonth(now);
    const pipeline = buildMonthlyBestSellerMapPipeline(shopId, start, now);
    const rows = await Order.aggregate(pipeline);
    const map = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const name = row?.name == null ? "" : String(row.name);
      if (!name) continue;
      map.set(name, (map.get(name) || 0) + (Number(row.quantity) || 0));
    }
    return map;
  } catch {
    return new Map();
  }
}

/**
 * today / this week / this month in a single aggregation. The outer match uses
 * the earliest of the three boundaries (a week can start in the previous
 * month) so no bucket is silently truncated.
 */
export function buildPeriodsPipeline(shopId, now = new Date()) {
  const todayStart = startOfIstDay(now);
  const todayEnd = endOfIstDay(todayStart);
  const weekStart = startOfIstWeek(now);
  const monthStart = startOfIstMonth(now);
  const overallStart = new Date(
    Math.min(todayStart.getTime(), weekStart.getTime(), monthStart.getTime()),
  );

  const bucket = (start) => [
    { $match: { createdAt: { $gte: start, $lte: todayEnd } } },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        revenue: { $sum: "$total" },
      },
    },
  ];

  return [
    {
      $match: {
        shop: toShopObjectId(shopId),
        status: "completed",
        createdAt: { $gte: overallStart, $lte: todayEnd },
      },
    },
    {
      $facet: {
        today: bucket(todayStart),
        week: bucket(weekStart),
        month: bucket(monthStart),
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Result shaping
// ---------------------------------------------------------------------------

/** Turns the summary facet output into `{ orders, revenue, itemsSold, averageOrderValue }`. */
export function summarizeAnalytics(facet) {
  const summary = facet?.summary?.[0] || {};
  const items = facet?.items?.[0] || {};

  const orders = Number(summary.orders) || 0;
  const revenue = roundMoney(summary.revenue);
  const itemsSold = Number(items.itemsSold) || 0;

  return {
    orders,
    revenue,
    itemsSold,
    averageOrderValue: orders > 0 ? Math.round(revenue / orders) : 0,
  };
}

/** Turns the periods facet output into today/week/month `{ orders, revenue }`. */
export function summarizePeriods(facet) {
  const pick = (rows) => {
    const row = rows?.[0] || {};
    return {
      orders: Number(row.orders) || 0,
      revenue: roundMoney(row.revenue),
    };
  };
  return {
    today: pick(facet?.today),
    week: pick(facet?.week),
    month: pick(facet?.month),
  };
}

export function normalizeBestSellers(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    name: String(row?.name ?? "Unknown item"),
    quantity: Number(row?.quantity) || 0,
    revenue: roundMoney(row?.revenue),
  }));
}

/**
 * Full analytics payload for one shop: range totals, best sellers, the
 * fixed today/week/month snapshot, plus (dashboard extension) the zero-filled
 * sales series, previous-period comparison and data-backed insights.
 *
 * `shopId` must already be an authorized, server-derived shop id.
 */
export async function getVendorProfileAnalytics({
  shopId,
  range = "month",
  startDate,
  endDate,
  now = new Date(),
  sort = "quantity",
} = {}) {
  const resolved = resolveDateRange({ range, startDate, endDate, now });
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  const sortKey = BEST_SELLER_SORTS.includes(String(sort)) ? String(sort) : "quantity";
  const shopObjectId = toShopObjectId(shopId);
  const skeleton = buildSeriesBuckets(resolved.start, resolved.end);
  const prev = previousRange(resolved.start, resolved.end);

  const [summaryRows, bestSellerRows, periodRows, prevSummaryRows, seriesRows, insightRows] =
    await Promise.all([
      Order.aggregate(buildSummaryPipeline(shopObjectId, resolved.start, resolved.end)),
      Order.aggregate(
        buildBestSellersPipeline(shopObjectId, resolved.start, resolved.end, BEST_SELLER_LIMIT, sortKey),
      ),
      Order.aggregate(buildPeriodsPipeline(shopObjectId, now)),
      Order.aggregate(buildSummaryPipeline(shopObjectId, prev.start, prev.end)),
      Order.aggregate(buildSeriesPipeline(shopObjectId, resolved.start, resolved.end, skeleton.granularity)),
      Order.aggregate(buildInsightsPipeline(shopObjectId, resolved.start, resolved.end)),
    ]);

  const summary = summarizeAnalytics(summaryRows[0]);
  const comparison = compareSummaries(summary, summarizeAnalytics(prevSummaryRows[0]));
  const points = shapeSeries(skeleton, seriesRows[0]);

  return {
    ok: true,
    range: resolved.range,
    label: resolved.label,
    startDate: formatIstDate(resolved.start),
    endDate: formatIstDate(resolved.end),
    summary,
    comparison,
    series: { granularity: skeleton.granularity, points },
    bestSellers: normalizeBestSellers(bestSellerRows),
    periods: summarizePeriods(periodRows[0]),
    insights: shapeInsights(insightRows[0], summary.orders, comparison.revenue.changePct),
  };
}

// ---------------------------------------------------------------------------
// Time series, comparison, insights, CSV export (dashboard extension)
// ---------------------------------------------------------------------------

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
// Insights need a minimum traffic level before a "best/worst" claim is made.
const MIN_ORDERS_FOR_WEEKDAY_INSIGHT = 7;

export const BEST_SELLER_SORTS = ["quantity", "revenue"];

/**
 * Picks the bucket size for a range: hourly for ≤2 days (Today + short
 * custom), daily up to ~2 months, weekly beyond that.
 */
export function resolveGranularity(start, end) {
  const days = (new Date(end).getTime() - new Date(start).getTime() + 1) / DAY_MS;
  if (days <= 2) return "hourly";
  if (days <= 62) return "daily";
  return "weekly";
}

function truncUnit(granularity) {
  return granularity === "hourly" ? "hour" : granularity === "daily" ? "day" : "week";
}

function stepMs(granularity) {
  return granularity === "hourly" ? 3600000 : granularity === "daily" ? DAY_MS : 7 * DAY_MS;
}

/**
 * Truncates an instant the same way the series pipeline does
 * (`$dateTrunc` with Asia/Kolkata, weeks starting Monday), using pure UTC
 * arithmetic: IST boundaries are fixed offsets, so truncation in IST is
 * truncation of (instant + offset) in UTC.
 */
export function truncIst(instant, granularity) {
  const shifted = new Date(new Date(instant).getTime() + IST_OFFSET_MS);
  if (granularity === "hourly") {
    shifted.setUTCMinutes(0, 0, 0);
  } else if (granularity === "daily") {
    shifted.setUTCHours(0, 0, 0, 0);
  } else {
    // Monday start: shifted weekday (0=Sun..6=Sat) -> days since Monday.
    shifted.setUTCHours(0, 0, 0, 0);
    const sinceMonday = (shifted.getUTCDay() + 6) % 7;
    shifted.setUTCDate(shifted.getUTCDate() - sinceMonday);
  }
  return new Date(shifted.getTime() - IST_OFFSET_MS);
}

function formatHourLabel(date) {
  const ist = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  const hour = ist.getUTCHours();
  const suffix = hour < 12 ? "am" : "pm";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}${suffix}`;
}

/**
 * Builds the full bucket skeleton for a range — every interval present even
 * when the database has no orders in it, so the graph never hides gaps.
 */
export function buildSeriesBuckets(start, end, granularity) {
  const gran = granularity || resolveGranularity(start, end);
  const step = stepMs(gran);
  const endMs = new Date(end).getTime();
  const buckets = [];
  for (let t = truncIst(start, gran).getTime(); t <= endMs; t += step) {
    const bucketStart = new Date(t);
    if (gran === "hourly") {
      buckets.push({ key: bucketStart.toISOString(), label: formatHourLabel(bucketStart), start: bucketStart });
    } else if (gran === "daily") {
      buckets.push({ key: bucketStart.toISOString(), label: formatIstDate(bucketStart), start: bucketStart });
    } else {
      const weekEnd = new Date(Math.min(t + 7 * DAY_MS - 1, endMs));
      buckets.push({
        key: bucketStart.toISOString(),
        label: `${formatIstDateLabel(bucketStart)} – ${formatIstDateLabel(weekEnd)}`,
        start: bucketStart,
      });
    }
  }
  return { granularity: gran, buckets };
}

/** Per-bucket orders/revenue/items for one shop over one range. */
export function buildSeriesPipeline(shopId, start, end, granularity) {
  const gran = granularity || resolveGranularity(start, end);
  return [
    { $match: completedRangeMatch(shopId, start, end) },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: {
                $dateTrunc: {
                  date: "$createdAt",
                  unit: truncUnit(gran),
                  timezone: "Asia/Kolkata",
                  ...(gran === "weekly" ? { startOfWeek: "Monday" } : {}),
                },
              },
              orders: { $sum: 1 },
              revenue: { $sum: "$total" },
            },
          },
        ],
        items: [
          { $unwind: "$items" },
          { $match: { "items.status": { $ne: "removed" } } },
          {
            $group: {
              _id: {
                $dateTrunc: {
                  date: "$createdAt",
                  unit: truncUnit(gran),
                  timezone: "Asia/Kolkata",
                  ...(gran === "weekly" ? { startOfWeek: "Monday" } : {}),
                },
              },
              itemsSold: { $sum: "$items.quantity" },
            },
          },
        ],
      },
    },
  ];
}

/** Merges series facet rows into the bucket skeleton; missing buckets stay 0. */
export function shapeSeries(skeleton, facet) {
  const byKey = new Map();
  for (const row of facet?.summary || []) {
    const key = new Date(row._id).toISOString();
    byKey.set(key, { orders: Number(row.orders) || 0, revenue: roundMoney(row.revenue) });
  }
  for (const row of facet?.items || []) {
    const key = new Date(row._id).toISOString();
    const entry = byKey.get(key) || { orders: 0, revenue: 0 };
    entry.itemsSold = Number(row.itemsSold) || 0;
    byKey.set(key, entry);
  }
  return skeleton.buckets.map((bucket) => {
    const found = byKey.get(bucket.key) || {};
    return {
      label: bucket.label,
      orders: found.orders || 0,
      revenue: found.revenue || 0,
      itemsSold: found.itemsSold || 0,
    };
  });
}

/**
 * The equivalent-duration window immediately before `[start, end]`.
 * `end` is inclusive, so the previous window ends 1ms before `start`.
 */
export function previousRange(start, end) {
  const startMs = new Date(start).getTime();
  const durationMs = new Date(end).getTime() - startMs + 1;
  return { start: new Date(startMs - durationMs), end: new Date(startMs - 1) };
}

/**
 * Percentage change, or null when there is no baseline to compare against.
 * Null means "no comparison", never 0 and never Infinity.
 */
export function percentChange(current, previous) {
  const prev = Number(previous) || 0;
  if (prev === 0) return null;
  return Math.round(((Number(current) - prev) / prev) * 1000) / 10;
}

export function compareSummaries(current, previous) {
  const prev = previous || { orders: 0, revenue: 0, itemsSold: 0, averageOrderValue: 0 };
  const pick = (value, old) => ({
    value,
    previous: old,
    changePct: percentChange(value, old),
  });
  return {
    orders: pick(current.orders, prev.orders),
    revenue: pick(current.revenue, prev.revenue),
    itemsSold: pick(current.itemsSold, prev.itemsSold),
    averageOrderValue: pick(current.averageOrderValue, prev.averageOrderValue),
  };
}

/** IST hour-of-day + day-of-week aggregates for insights, one round trip. */
export function buildInsightsPipeline(shopId, start, end) {
  return [
    { $match: completedRangeMatch(shopId, start, end) },
    {
      $facet: {
        byHour: [
          {
            $group: {
              _id: { $hour: { date: "$createdAt", timezone: "Asia/Kolkata" } },
              orders: { $sum: 1 },
              revenue: { $sum: "$total" },
            },
          },
          { $sort: { orders: -1 } },
        ],
        byWeekday: [
          {
            $group: {
              // 1 = Sunday .. 7 = Saturday.
              _id: { $dayOfWeek: { date: "$createdAt", timezone: "Asia/Kolkata" } },
              orders: { $sum: 1 },
              revenue: { $sum: "$total" },
            },
          },
          { $sort: { orders: -1 } },
        ],
      },
    },
  ];
}

function weekdayName(dayOfWeek) {
  return WEEKDAY_NAMES[(Number(dayOfWeek) - 1 + 7) % 7] || "Unknown";
}

/**
 * Data-backed insights. Returns null fields (not fabricated claims) when the
 * traffic is too thin for a "best/worst" statement.
 */
export function shapeInsights(facet, totalOrders, trendPct) {
  const hours = Array.isArray(facet?.byHour) ? facet.byHour : [];
  const days = Array.isArray(facet?.byWeekday) ? facet.byWeekday : [];

  const peak = hours.length > 0 ? hours[0] : null;
  const enoughDays = (Number(totalOrders) || 0) >= MIN_ORDERS_FOR_WEEKDAY_INSIGHT && days.length > 1;

  return {
    peakHour:
      peak && Number(peak.orders) > 0
        ? { hour: Number(peak._id), orders: Number(peak.orders), revenue: roundMoney(peak.revenue) }
        : null,
    bestWeekday: enoughDays
      ? { weekday: weekdayName(days[0]._id), orders: Number(days[0].orders), revenue: roundMoney(days[0].revenue) }
      : null,
    worstWeekday: enoughDays
      ? {
          weekday: weekdayName(days[days.length - 1]._id),
          orders: Number(days[days.length - 1].orders),
          revenue: roundMoney(days[days.length - 1].revenue),
        }
      : null,
    trendPct: typeof trendPct === "number" ? trendPct : null,
  };
}

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Builds the downloadable report. Aggregates only — customer names, phones,
 * addresses and order/payment identifiers never enter this output.
 */
export function buildAnalyticsCsv({ label, startDate, endDate, summary, comparison, series, bestSellers, insights }) {
  const rows = [["FlashFoods Vendor Analytics Report"]];
  rows.push(["Period", label || "", `${startDate || ""} to ${endDate || ""}`]);
  rows.push([]);
  rows.push(["Summary"]);
  rows.push(["Metric", "Value", "Previous period", "Change %"]);
  for (const [name, entry] of Object.entries(comparison || {})) {
    rows.push([name, entry.value ?? "", entry.previous ?? "", entry.changePct ?? "n/a"]);
  }
  rows.push([]);
  rows.push(["Sales breakdown", `(${series?.granularity || "daily"})`]);
  rows.push(["Interval", "Orders", "Revenue", "Items sold"]);
  for (const point of series?.points || []) {
    rows.push([point.label, point.orders, point.revenue, point.itemsSold]);
  }
  rows.push([]);
  rows.push(["Top selling items"]);
  rows.push(["Item", "Quantity sold", "Revenue"]);
  for (const item of bestSellers || []) {
    rows.push([item.name, item.quantity, item.revenue]);
  }
  rows.push([]);
  rows.push(["Insights"]);
  rows.push(["Peak hour", insights?.peakHour ? `${insights.peakHour.hour}:00 IST (${insights.peakHour.orders} orders)` : "Not enough data"]);
  rows.push(["Best weekday", insights?.bestWeekday ? `${insights.bestWeekday.weekday} (${insights.bestWeekday.orders} orders)` : "Not enough data"]);
  rows.push(["Lowest weekday", insights?.worstWeekday ? `${insights.worstWeekday.weekday} (${insights.worstWeekday.orders} orders)` : "Not enough data"]);
  void summary;
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Profile editing
// ---------------------------------------------------------------------------

/**
 * Validates a vendor profile edit and returns ONLY the allowed fields.
 *
 * The allowlist is the whole point: anything the vendor must not change
 * (role, shop, isActive, email, password, payment/security fields) is dropped
 * here rather than being filtered later, so a crafted body can never mass
 * assign onto the user document.
 */
export function validateVendorProfileUpdate({ name, phone } = {}) {
  const updates = {};

  const hasName = name !== undefined && name !== null;
  const hasPhone = phone !== undefined && phone !== null;

  if (!hasName && !hasPhone) {
    return { ok: false, error: "Nothing to update." };
  }

  // Nested form encoding (`name[x]=..`) or a crafted JSON body can deliver an
  // object/array here; only flat strings are ever accepted.
  if (hasName && typeof name !== "string") {
    return { ok: false, field: "name", error: "Enter a valid name." };
  }
  if (hasPhone && typeof phone !== "string") {
    return {
      ok: false,
      field: "phone",
      error: "Enter a valid 10-digit Indian mobile number.",
    };
  }

  if (hasName) {
    const clean = String(name).replace(/\s+/g, " ").trim();
    if (!clean) {
      return { ok: false, field: "name", error: "Name is required." };
    }
    if (clean.length < 2) {
      return {
        ok: false,
        field: "name",
        error: "Name must be at least 2 characters.",
      };
    }
    if (clean.length > VENDOR_NAME_MAX_LENGTH) {
      return {
        ok: false,
        field: "name",
        error: `Name must be ${VENDOR_NAME_MAX_LENGTH} characters or fewer.`,
      };
    }
    updates.name = clean;
  }

  if (hasPhone) {
    const raw = String(phone).trim();
    if (!raw) {
      // Vendors may clear an optional phone number.
      updates.phone = "";
    } else {
      const digits = validateIndianPhone(raw);
      if (!digits) {
        return {
          ok: false,
          field: "phone",
          error: "Enter a valid 10-digit Indian mobile number.",
        };
      }
      updates.phone = digits;
    }
  }

  return { ok: true, updates };
}
