import mongoose from "mongoose";

const variantSchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const menuItemSchema = new mongoose.Schema(
  {
    shop: { type: mongoose.Schema.Types.ObjectId, ref: "Shop", required: true },
    name: { type: String, required: true, trim: true },
    category: { type: String, default: "", trim: true },
    description: { type: String, default: "" },
    price: { type: Number, required: true, min: 0 },
    image: { type: String, default: "" },
    available: { type: Boolean, default: true },
    // `available` is the effective state shown to students. `manualAvailable`
    // preserves the vendor's explicit choice so stock exhaustion can never
    // reopen an item the vendor intentionally disabled.
    manualAvailable: { type: Boolean, default: null },
    // Inventory is optional. `inventoryStock` is the current remaining
    // purchasable quantity. `inventoryReserved` is deprecated historical data
    // retained for audit and must never be subtracted from stock.
    inventoryEnabled: { type: Boolean, default: false },
    inventoryStock: { type: Number, default: null, min: 0 },
    // Daily baseline restored by the shop's scheduled/manual reset. Kept
    // separate from inventoryStock so editing one never silently changes the
    // other; reset sets inventoryStock = defaultStock.
    defaultStock: { type: Number, default: null, min: 0 },
    // Per-item preparation time in whole minutes. null means "not configured";
    // 1-240 are the accepted values (validated in utils/inventory.js).
    prepTimeMinutes: { type: Number, default: null, min: 1, max: 240 },
    inventoryReserved: { type: Number, default: 0, min: 0 },
    inventoryUpdatedAt: { type: Date, default: null },

    foodType: {
      type: String,
      enum: ["veg", "non-veg", "egg", "unknown"],
      default: "unknown",
    },
    variants: {
      type: [variantSchema],
      default: [{ label: "Regular", price: 0 }],
    },
  },
  { timestamps: true }
);

menuItemSchema.index({ shop: 1, name: 1 });
menuItemSchema.index({ shop: 1, available: 1, inventoryEnabled: 1 });

export const MenuItem = mongoose.model("MenuItem", menuItemSchema);
