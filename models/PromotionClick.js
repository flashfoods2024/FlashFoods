import mongoose from "mongoose";

// Immutable snapshot of one promotion click. Contact fields are copied at
// click time so later profile edits do not rewrite click history.
const promotionClickSchema = new mongoose.Schema({
  promotion: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Promotion",
    required: true,
    index: true,
  },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  name: { type: String, default: "", trim: true },
  email: { type: String, default: "", trim: true },
  phone: { type: String, default: "", trim: true },
  clickedAt: { type: Date, default: Date.now },
});

promotionClickSchema.index({ promotion: 1, clickedAt: -1 });

export const PromotionClick = mongoose.model("PromotionClick", promotionClickSchema);
