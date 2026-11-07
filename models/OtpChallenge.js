import mongoose from "mongoose";

/**
 * One-time email code that gates a Google-based student registration.
 *
 * Only a keyed hash of the code is stored; the plaintext exists solely inside
 * the delivery call. One document exists per (purpose, email) — the unique
 * index is what makes "one live code per email" true under concurrent requests.
 */
const otpChallengeSchema = new mongoose.Schema(
  {
    purpose: {
      type: String,
      enum: ["student-registration"],
      required: true,
    },
    email: { type: String, required: true, lowercase: true, trim: true },
    // Verified Google identity the pending registration belongs to.
    googleId: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    otpHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    // Number of codes issued for this challenge (initial send + resends).
    sendCount: { type: Number, default: 0 },
    lastSentAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

otpChallengeSchema.index({ purpose: 1, email: 1 }, { unique: true });
// Expired challenges are disposable; a TTL index keeps the collection small.
otpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OtpChallenge = mongoose.model("OtpChallenge", otpChallengeSchema);
