import { Router } from "express";
import mongoose from "mongoose";
import { Shop } from "../../models/Shop.js";
import { isValidShopLocation } from "../../utils/shop-location.js";

export const mapsLinkRouter = Router();

const RATE_LIMIT_MAX = 10;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REDIRECT_HOPS = 3;
const DEFAULT_FETCH_TIMEOUT_MS = 5000;
const QUERY_COORD_KEYS = new Set(["q", "ll", "destination", "query"]);
const PATH_COORD_PATTERN =
  /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,([0-9]+(?:\.[0-9]+)?)([zm]))?/i;
const QUERY_COORD_PATTERN = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\b/;
const MISSING_COORDS_ERROR =
  "Could not extract coordinates from link — try opening it in Google Maps and copying the link from the place page (the URL should contain /@lat,lng).";
const EMBED_COORDS_ERROR =
  "Embed link has no coordinates — paste the link from the place page (Share → Copy link) or use Use my current location.";
const LOW_ZOOM_VIEWPORT_ERROR =
  "Link resolves to a zoomed-out map view, not the shop's exact pin. Open the shop in Google Maps → tap Share → Copy link (from the place page), or use Use my current location.";
const PIN_8M2_PATTERN = /!8m2!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/;
const PIN_3D4D_PATTERN = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/;
const PB_LNG_LAT_PATTERN = /[!]2d(-?\d+\.\d+)[!]3d(-?\d+\.\d+)/;
const PB_LAT_LNG_PATTERN = /[!]3d(-?\d+\.\d+)[!]2d(-?\d+\.\d+)/;
const EMBED_CAMERA_DISTANCE_PATTERN = /!1d([0-9]+(?:\.[0-9]+)?)/;
const MIN_ZOOM = 15;
const MAX_CAMERA_DISTANCE_METRES = 200;

const rateLimitBuckets = new Map();
let fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS;
let mapsLinkFetch = (url, options) => globalThis.fetch(url, options);

export function __resetMapsLinkRateLimitForTests() {
  rateLimitBuckets.clear();
}

export function __setMapsLinkFetchForTests(fetchImpl) {
  mapsLinkFetch =
    typeof fetchImpl === "function"
      ? fetchImpl
      : (url, options) => globalThis.fetch(url, options);
}

export function __setMapsLinkFetchTimeoutMsForTests(ms) {
  const value = Number(ms);
  fetchTimeoutMs = Number.isFinite(value) && value > 0 ? value : DEFAULT_FETCH_TIMEOUT_MS;
}

function requireMapsLinkUser(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: "Unauthorized." });
  }
  if (req.user.role !== "vendor" && req.user.role !== "admin") {
    return res.status(403).json({ error: "Vendor or admin access only." });
  }
  return next();
}

function mapsLinkRateLimit(req, res, next) {
  const key = String(req.user._id);
  const now = Date.now();
  let bucket = rateLimitBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitBuckets.set(key, bucket);
    if (rateLimitBuckets.size > 1000) {
      for (const [k, v] of rateLimitBuckets) {
        if (now >= v.resetAt) rateLimitBuckets.delete(k);
      }
    }
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_MAX) {
    return res.status(429).json({
      error: "Too many link lookups. Please wait a minute and try again.",
    });
  }
  return next();
}

function safeHost(rawUrl) {
  try {
    return new URL(String(rawUrl)).hostname;
  } catch {
    return "invalid";
  }
}

function parseAllowedMapsUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { ok: false, error: "URL is required." };
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Only Google Maps links are allowed." };
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return { ok: false, error: "Only Google Maps links are allowed." };
  }

  const host = url.hostname.toLowerCase();
  const isMapsPath =
    url.pathname === "/maps" || url.pathname.startsWith("/maps/");
  const allowed =
    (host === "www.google.com" && isMapsPath) ||
    host === "maps.google.com" ||
    host === "maps.app.goo.gl" ||
    (host === "goo.gl" && isMapsPath);
  if (!allowed) {
    return { ok: false, error: "Only Google Maps links are allowed." };
  }
  return { ok: true, url };
}

function extractQueryCoordinates(url) {
  for (const [key, value] of url.searchParams) {
    if (!QUERY_COORD_KEYS.has(key.toLowerCase())) continue;
    const match = value.match(QUERY_COORD_PATTERN);
    if (match) {
      return { lat: Number(match[1]), lng: Number(match[2]) };
    }
  }
  return null;
}

function extractDataPin(source) {
  const marker = source.match(PIN_8M2_PATTERN);
  if (marker) return { lat: Number(marker[1]), lng: Number(marker[2]) };
  const pin = source.match(PIN_3D4D_PATTERN);
  if (pin) return { lat: Number(pin[1]), lng: Number(pin[2]) };
  return null;
}

function extractPlacePin(url) {
  const dataPin = extractDataPin(url.href);
  if (dataPin) return { ok: true, ...dataPin };

  const queryCoords = extractQueryCoordinates(url);
  if (queryCoords) return { ok: true, ...queryCoords };

  const pathMatch = url.pathname.match(PATH_COORD_PATTERN);
  if (!pathMatch) return null;
  const lat = Number(pathMatch[1]);
  const lng = Number(pathMatch[2]);
  const amount =
    pathMatch[3] !== undefined ? Number(pathMatch[3]) : null;
  const unit = pathMatch[4] ? pathMatch[4].toLowerCase() : "";
  if (!unit) return { ok: true, lat, lng };
  if (unit === "z") {
    if (!Number.isFinite(amount) || amount < MIN_ZOOM) {
      return { ok: false, error: LOW_ZOOM_VIEWPORT_ERROR };
    }
    return { ok: true, lat, lng };
  }
  if (unit === "m") {
    if (!Number.isFinite(amount) || amount > MAX_CAMERA_DISTANCE_METRES) {
      return { ok: false, error: LOW_ZOOM_VIEWPORT_ERROR };
    }
    return { ok: true, lat, lng };
  }
  return { ok: false, error: LOW_ZOOM_VIEWPORT_ERROR };
}

function isEmbedUrl(url) {
  return url.pathname === "/maps/embed" || url.pathname.startsWith("/maps/embed/");
}

function extractEmbedCoordinates(url) {
  if (!isEmbedUrl(url)) return null;
  const candidates = [];
  for (const [key, value] of url.searchParams) {
    if (key.toLowerCase() === "pb") candidates.push(value);
  }
  candidates.push(url.href);

  for (const source of candidates) {
    const marker = extractDataPin(source);
    if (marker) return { ok: true, ...marker };
  }

  const queryCoords = extractQueryCoordinates(url);
  if (queryCoords) return { ok: true, ...queryCoords };

  let cameraDistance = null;
  for (const source of candidates) {
    const match = source.match(EMBED_CAMERA_DISTANCE_PATTERN);
    if (match) {
      cameraDistance = Number(match[1]);
      break;
    }
  }

  for (const source of candidates) {
    const lngLat = source.match(PB_LNG_LAT_PATTERN);
    if (lngLat) {
      if (
        cameraDistance !== null &&
        cameraDistance > MAX_CAMERA_DISTANCE_METRES
      ) {
        return { ok: false, error: LOW_ZOOM_VIEWPORT_ERROR };
      }
      return { ok: true, lat: Number(lngLat[2]), lng: Number(lngLat[1]) };
    }
    const latLng = source.match(PB_LAT_LNG_PATTERN);
    if (latLng) {
      if (
        cameraDistance !== null &&
        cameraDistance > MAX_CAMERA_DISTANCE_METRES
      ) {
        return { ok: false, error: LOW_ZOOM_VIEWPORT_ERROR };
      }
      return { ok: true, lat: Number(latLng[1]), lng: Number(latLng[2]) };
    }
  }
  return null;
}

function extractUrlCoordinates(url) {
  if (isEmbedUrl(url)) {
    return (
      extractEmbedCoordinates(url) || {
        ok: false,
        error: EMBED_COORDS_ERROR,
      }
    );
  }
  return extractPlacePin(url);
}

function validateCoordinates(lat, lng) {
  if (!isValidShopLocation(lat, lng)) {
    return {
      ok: false,
      error:
        "Coordinates are out of range. Latitude must be between -90 and 90 and longitude between -180 and 180.",
    };
  }
  return { ok: true, lat, lng };
}

async function fetchHop(url) {
  const controller = new AbortController();
  let timer;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const error = new Error("maps link fetch timeout");
        error.code = "ETIMEDOUT";
        reject(error);
      }, fetchTimeoutMs);
    });
    return await Promise.race([
      Promise.resolve(
        mapsLinkFetch(url, { redirect: "manual", signal: controller.signal }),
      ),
      timeoutPromise,
    ]);
  } catch (error) {
    return { error };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveMapsLink(rawUrl) {
  const parsed = parseAllowedMapsUrl(rawUrl);
  if (!parsed.ok) return parsed;

  let current = parsed.url;
  const direct = extractUrlCoordinates(current);
  if (direct) {
    if (!direct.ok) return { ok: false, error: direct.error };
    return validateCoordinates(direct.lat, direct.lng);
  }

  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetchHop(current.href);
    if (response && response.error) {
      const error = response.error;
      console.warn(`[maps-link] fetch failed host=${safeHost(current.href)}`);
      if (error?.code === "ETIMEDOUT" || error?.name === "AbortError") {
        return {
          ok: false,
          error: "Google Maps link resolution timed out. Please try again.",
        };
      }
      return {
        ok: false,
        error: "Could not fetch the Google Maps link. Check the link and try again.",
      };
    }

    const headers = response?.headers;
    let location = null;
    if (headers && typeof headers.get === "function") {
      location = headers.get("location");
    }
    if (!location && headers && typeof headers.location === "string") {
      location = headers.location;
    }
    if (!location) break;

    let nextUrl;
    try {
      nextUrl = new URL(location, current);
    } catch {
      break;
    }
    const nextParsed = parseAllowedMapsUrl(nextUrl.href);
    if (!nextParsed.ok) return nextParsed;
    current = nextParsed.url;

    const coords = extractUrlCoordinates(current);
    if (coords) {
      if (!coords.ok) return { ok: false, error: coords.error };
      return validateCoordinates(coords.lat, coords.lng);
    }
  }

  return { ok: false, error: MISSING_COORDS_ERROR };
}

mapsLinkRouter.post(
  "/shop/location-from-url",
  requireMapsLinkUser,
  mapsLinkRateLimit,
  async (req, res) => {
    try {
      const rawUrl = req.body?.url ?? req.body?.shopLocationUrl;
      if (typeof rawUrl !== "string") {
        return res.status(400).json({ error: "URL is required." });
      }

      let shopId;
      if (req.user.role === "vendor") {
        shopId = req.user.shop;
        if (!shopId) {
          return res.status(403).json({ error: "Vendor shop not found." });
        }
      } else {
        shopId = req.body?.shopId ?? req.query?.shopId;
        if (!shopId || !mongoose.isValidObjectId(String(shopId))) {
          return res.status(400).json({ error: "Shop is required." });
        }
      }

      const result = await resolveMapsLink(rawUrl);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }

      const shop = await Shop.findById(shopId);
      if (!shop) return res.status(404).json({ error: "Shop not found." });
      shop.shopLocation = { lat: result.lat, lng: result.lng };
      await shop.save();
      return res.json({ lat: result.lat, lng: result.lng, saved: true });
    } catch {
      console.warn(
        `[maps-link] unexpected failure host=${safeHost(req.body?.url ?? req.body?.shopLocationUrl)}`,
      );
      return res
        .status(400)
        .json({ error: "Could not resolve Google Maps link." });
    }
  },
);

mapsLinkRouter.post(
  "/resolve-maps-link",
  requireMapsLinkUser,
  mapsLinkRateLimit,
  async (req, res) => {
    try {
      const rawUrl = req.body?.url;
      if (typeof rawUrl !== "string") {
        return res.status(400).json({ error: "URL is required." });
      }
      const result = await resolveMapsLink(rawUrl);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      return res.json({ lat: result.lat, lng: result.lng });
    } catch {
      console.warn(
        `[maps-link] unexpected failure host=${safeHost(req.body?.url)}`,
      );
      return res
        .status(400)
        .json({ error: "Could not resolve Google Maps link." });
    }
  },
);
