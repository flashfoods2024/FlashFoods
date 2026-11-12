import mongoose from "mongoose";

/**
 * One-time email code that gates a student registration.
 *
 * Two purposes share the same code, caps and TTL:
 * - `student-registration` carries the Google-verified identity (`googleId`).
 * - `manual-registration` carries the pending bcrypt hash of the password
 *   chosen at the email/password step (`passwordHash`).
 *
 * Only a keyed hash of the code is stored; the plaintext exists solely inside
 * the delivery call. One document exists per (purpose, email) — the unique
 * index is what makes "one live code per email" true under concurrent requests.
 */
export const REGISTRATION_PURPOSE = "student-registration";
export const MANUAL_REGISTRATION_PURPOSE = "manual-registration";

const otpChallengeSchema = new mongoose.Schema(
  {
    purpose: {
      type: String,
      enum: [REGISTRATION_PURPOSE, MANUAL_REGISTRATION_PURPOSE],
      required: true,
    },
    email: { type: String, required: true, lowercase: true, trim: true },
    // Verified Google identity the pending registration belongs to. Required
    // only for the Google flow; manual challenges have no Google subject.
    googleId: {
      type: String,
      default: undefined,
      required: function () {
        return this.purpose === REGISTRATION_PURPOSE;
      },
    },
    // bcrypt output for a pending manual registration. Never plaintext, and
    // required only for the manual flow so existing Google documents and
    // writes remain valid.
    passwordHash: {
      type: String,
      default: undefined,
      required: function () {
        return this.purpose === MANUAL_REGISTRATION_PURPOSE;
      },
    },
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
