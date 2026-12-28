import mongoose from "mongoose";
import { bumpAll as cacheBump } from "../utils/cache.js";

// Admin-managed promotional slides shown on the student home page.
//
// A promotion is platform-wide (not shop-scoped). Scheduling is stored as
// absolute Dates: null means "no boundary". `clicks` is a single atomic
// counter incremented by GET /promotions/:id/click.
const promotionSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    subtitle: { type: String, default: "", trim: true, maxlength: 160 },
    imageUrl: { type: String, default: "", trim: true },
    // Cloudinary public id, kept so a replaced/deleted image can be removed.
    imagePublicId: { type: String, default: "", trim: true },
    linkUrl: { type: String, default: "", trim: true },
    ctaLabel: { type: String, default: "Order now", trim: true, maxlength: 40 },
    sortOrder: { type: Number, default: 0, min: 0, max: 999 },
    isActive: { type: Boolean, default: true },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    clicks: { type: Number, default: 0, min: 0 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

promotionSchema.index({ isActive: 1, sortOrder: 1, startsAt: 1, endsAt: 1 });

for (const hook of ["save", "updateOne", "updateMany", "findOneAndUpdate", "findOneAndDelete", "deleteOne", "deleteMany", "insertMany", "bulkWrite"]) {
  promotionSchema.post(hook, () => cacheBump());
}

export const Promotion = mongoose.model("Promotion", promotionSchema);
