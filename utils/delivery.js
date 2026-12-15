// Delivery fulfillment rules for Phase 2.
//
// Money is integer paise and entirely server-authoritative: the client fee is
// never read. A delivery order needs the shop's delivery option enabled and a
// non-empty landmark text. Coordinates are optional; a text-only address
// (source: "text") is accepted when GPS is denied. When coordinates are
// present both must be finite and in range.

export const FULFILLMENT_TYPES = ["pickup", "delivery"];

export function normalizeFulfillmentType(value) {
  if (value === undefined || value === null) return { ok: true, value: "pickup" };
  const raw = String(value).trim().toLowerCase();
  if (raw === "" || raw === "pickup") return { ok: true, value: "pickup" };
  if (raw === "delivery") return { ok: true, value: "delivery" };
  return { ok: false, error: "Invalid fulfillment type." };
}

// Server-side delivery fee in integer paise from the shop setting. Anything
// invalid, disabled or non-delivery collapses to zero.
export function computeDeliveryFeePaise(shop, fulfillmentType) {
  if (fulfillmentType !== "delivery") return 0;
  if (!shop || shop.deliveryEnabled !== true) return 0;
  const fee = Number(shop.deliveryFeePaise);
  if (!Number.isFinite(fee) || fee <= 0) return 0;
  return Math.round(fee);
}

function parseCoordinate(value) {
  if (value === undefined || value === null) return { present: false, value: null };
  if (typeof value === "string" && value.trim() === "") return { present: false, value: null };
  const n = Number(value);
  if (!Number.isFinite(n)) return { present: true, value: NaN };
  return { present: true, value: n };
}

export function normalizeDeliveryAddress(raw) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch (error) {
      value = null;
    }
  }
  if (!value || typeof value !== "object") {
    return { ok: false, error: "Delivery address is required." };
  }
  const landmark = String(value.landmark ?? "").trim();
  if (!landmark) {
    return { ok: false, error: "House / Flat / Landmark is required for delivery." };
  }
  if (landmark.length > 300) {
    return { ok: false, error: "House / Flat / Landmark is too long." };
  }

  const latParsed = parseCoordinate(value.lat);
  const lngParsed = parseCoordinate(value.lng);
  if (latParsed.present !== lngParsed.present) {
    return { ok: false, error: "Delivery location is incomplete. Set both latitude and longitude." };
  }

  let lat = null;
  let lng = null;
  let source = "text";
  if (latParsed.present) {
    if (
      !Number.isFinite(latParsed.value) ||
      !Number.isFinite(lngParsed.value) ||
      latParsed.value < -90 ||
      latParsed.value > 90 ||
      lngParsed.value < -180 ||
      lngParsed.value > 180
    ) {
      return { ok: false, error: "Delivery location is invalid." };
    }
    lat = latParsed.value;
    lng = lngParsed.value;
    const rawSource = String(value.source ?? "").trim().toLowerCase();
    source = rawSource === "geolocation" ? "geolocation" : "pin";
  }

  const addressLabel = String(value.addressLabel ?? "").trim().slice(0, 200);
  const address = { lat, lng, landmark, source };
  if (addressLabel) address.addressLabel = addressLabel;
  return { ok: true, address };
}

// Validate a checkout request's fulfillment fields against the persisted shop.
// Returns { ok: true, fulfillmentType, deliveryFeePaise, deliveryAddress } or
// { ok: false, error }.
export function validateDeliveryRequest({ shop, fulfillmentType, deliveryAddress }) {
  const normalized = normalizeFulfillmentType(fulfillmentType);
  if (!normalized.ok) return normalized;
  const type = normalized.value;

  if (type === "pickup") {
    return {
      ok: true,
      fulfillmentType: "pickup",
      deliveryFeePaise: 0,
      deliveryAddress: null,
    };
  }

  if (!shop || shop.deliveryEnabled !== true) {
    return { ok: false, error: "Delivery is not available for this shop." };
  }

  const address = normalizeDeliveryAddress(deliveryAddress);
  if (!address.ok) return address;

  return {
    ok: true,
    fulfillmentType: "delivery",
    deliveryFeePaise: computeDeliveryFeePaise(shop, "delivery"),
    deliveryAddress: address.address,
  };
}
