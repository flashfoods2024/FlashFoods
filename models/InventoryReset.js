import mongoose from "mongoose";

/**
 * One record per reset execution.
 *
 * The unique partial index on (shop, businessDate) for scheduled runs is the
 * cross-process duplicate-reset guard: the second concurrent insert fails with
 * E11000, so the stock restore happens at most once per shop per business date
 * no matter how many application instances run the scheduler. Manual resets are
 * deliberately excluded from the unique claim (a vendor may reset again after
 * selling stock during the day) but are still recorded for auditability.
 */
const inventoryResetSchema = new mongoose.Schema(
  {
    shop: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Shop",
      required: true,
      index: true,
    },
    // Calendar date in the shop's timezone, formatted YYYY-MM-DD.
    businessDate: { type: String, required: true },
    timezone: { type: String, default: "Asia/Kolkata" },
    trigger: {
      type: String,
      enum: ["scheduled", "manual"],
      required: true,
    },
    status: {
      type: String,
      enum: ["running", "completed", "failed"],
      default: "running",
    },
    // The shop reset time in force when the run started (HH:MM).
    resetTime: { type: String, default: "" },
    startedAt: { type: Date, default: () => new Date() },
    completedAt: { type: Date, default: null },
    itemsReset: { type: Number, default: 0, min: 0 },
    // Items skipped because they have no configured default stock, or because
    // a purchase/manual edit landed while the reset was running.
    itemsSkipped: { type: Number, default: 0, min: 0 },
    // Items already equal to their default, left untouched.
    itemsUnchanged: { type: Number, default: 0, min: 0 },
    error: { type: String, default: "" },
  },
  { timestamps: true },
);

inventoryResetSchema.index(
  { shop: 1, businessDate: 1 },
  {
    unique: true,
    partialFilterExpression: { trigger: "scheduled" },
  },
);

inventoryResetSchema.index({ shop: 1, startedAt: -1 });

export const InventoryReset = mongoose.model("InventoryReset", inventoryResetSchema);
