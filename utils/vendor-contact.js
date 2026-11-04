// Vendor contact shown on student order cards. The number comes from the
// User account linked to the order's shop (Shop.vendor), never from the client.
export const VENDOR_CONTACT_MESSAGE =
  "If the vendor doesn't accept or cancels your order, please contact them.";

/**
 * Normalize a stored contact phone into display text and a tel: target.
 * Returns null for empty or unusable values so callers can fall back cleanly.
 *
 * @param {unknown} value
 * @returns {{ display: string, tel: string } | null}
 */
export function formatContactPhone(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;

  let digits = raw.replace(/\D/g, "");
  if (!digits) return null;

  // Accept the Indian trunk prefix form (0XXXXXXXXXX).
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }

  if (digits.length === 10) {
    return {
      display: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`,
      tel: `+91${digits}`,
    };
  }

  if (digits.length === 12 && digits.startsWith("91")) {
    const local = digits.slice(2);
    return {
      display: `+91 ${local.slice(0, 5)} ${local.slice(5)}`,
      tel: `+${digits}`,
    };
  }

  // Anything outside a plausible international length is treated as missing
  // rather than rendered as a broken or misleading phone number.
  if (digits.length < 8 || digits.length > 15) return null;

  return { display: `+${digits}`, tel: `+${digits}` };
}
