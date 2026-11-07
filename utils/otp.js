import crypto from "crypto";

export function generateOtp() {
  // 6-digit numeric code from a CSPRNG. Used for pickup verification, where a
  // code stays valid while its order is `ready_for_pickup` and becomes unusable
  // once verification completes the order (the verifier requires that status),
  // and for registration email codes, whose expiry is tracked separately.
  const n = crypto.randomInt(0, 1000000);
  return String(n).padStart(6, "0");
}
