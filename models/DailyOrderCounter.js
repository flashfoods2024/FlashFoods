import mongoose from "mongoose";

// Atomic per-shop per-day order number sequence. Allocation is a single
// findOneAndUpdate($inc) so concurrent order creations can never share a
// number. Shape mirrors InvoiceCounter; the unique compound index is the
// cross-process first-creation guard (concurrent upserts race to insert,
// the loser gets E11000 and retries the increment).
const dailyOrderCounterSchema = new mongoose.Schema(
  {
    shop: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Shop",
      required: true,
    },
    // Calendar date in Asia/Kolkata, formatted YYYY-MM-DD.
    businessDate: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { timestamps: true },
);

dailyOrderCounterSchema.index({ shop: 1, businessDate: 1 }, { unique: true });

export const DailyOrderCounter = mongoose.model(
  "DailyOrderCounter",
  dailyOrderCounterSchema,
);
