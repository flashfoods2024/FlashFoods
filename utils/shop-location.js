export function isValidShopLocation(lat, lng) {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function parseShopLocation(latInput, lngInput) {
  const latRaw = latInput == null ? "" : String(latInput).trim();
  const lngRaw = lngInput == null ? "" : String(lngInput).trim();

  if (!latRaw && !lngRaw) return { ok: true, location: null };
  if (!latRaw || !lngRaw) {
    return {
      ok: false,
      error: "Enter both latitude and longitude for the shop location.",
    };
  }

  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return {
      ok: false,
      error: "Shop location latitude and longitude must be valid numbers.",
    };
  }
  if (lat < -90 || lat > 90) {
    return {
      ok: false,
      error: "Shop location latitude must be between -90 and 90.",
    };
  }
  if (lng < -180 || lng > 180) {
    return {
      ok: false,
      error: "Shop location longitude must be between -180 and 180.",
    };
  }

  return { ok: true, location: { lat, lng } };
}
