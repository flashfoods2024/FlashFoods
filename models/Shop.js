import mongoose from "mongoose";
import { bumpAll as cacheBump } from "../utils/cache.js";

const shopSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    description: { type: String, default: "" },
    image: { type: String, default: "" },
    // Optional coordinates for the student directions shortcut. Old shops
    // have no location and simply hide the icon.
    shopLocation: {
      lat: { type: Number },
      lng: { type: Number },
    },
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    paymentGateway: {
      type: String,
      enum: ["razorpay", "easebuzz", "phonepe", "paytm", "bharatpe"],
      default: "razorpay",
    },

    paymentConfigured: {
      type: Boolean,
      default: false,
    },

    paymentSettings: {
      merchantId: { type: String, default: "" },
      apiKey: { type: String, default: "" },
      apiSecret: { type: String, default: "" },
      razorpay: {
        keyId: { type: String, default: "" },
        keySecret: { type: String, default: "" },
        webhookSecret: { type: String, default: "" },
      },
      easebuzz: {
        merchantKey: { type: String, default: "" },
        salt: { type: String, default: "" },
        // "test" (sandbox) or "prod" (live).
        env: { type: String, enum: ["test", "prod"], default: "test" },
      },
      phonepe: {
        clientId: { type: String, default: "" },
        clientSecret: { type: String, default: "" },
        clientVersion: { type: String, default: "" },
        env: { type: String, enum: ["UAT", "PROD"], default: "UAT" },
      },
    },
    isOpen: {
      type: Boolean,
      default: true,
    },
    // IST calendar day of the last manual open/close toggle. A manual value
    // stamped on a previous IST day is ignored by the availability calculation
    // so the scheduled operating hours take over at midnight. Null/legacy
    // documents keep the historical always-persist behaviour.
    manualOverrideAt: {
      type: Date,
      default: null,
    },
    // Operating hours as 24-hour "HH:MM" strings in IST. Empty string means
    // "no hours configured" and availability falls back to the isOpen flag.
    openingTime: {
      type: String,
      default: "",
      trim: true,
    },
    closingTime: {
      type: String,
      default: "",
      trim: true,
    },
    // Pickup-slot configuration. When `enabled`, students must choose one of
    // the generated slots (see utils/pickup-slots.js) and capacity is enforced
    // server-side via the PickupSlotBooking ledger.
    pickupSlots: {
      enabled: { type: Boolean, default: false },
      startTime: { type: String, default: "", trim: true },
      endTime: { type: String, default: "", trim: true },
      durationMinutes: { type: Number, default: 15, min: 5, max: 240 },
      capacity: { type: Number, default: 10, min: 1, max: 500 },
      daysAhead: { type: Number, default: 1, min: 0, max: 7 },
    },
    orderAutomation: {
      autoReadyAtPickupTime: { type: Boolean, default: false },
    },
    // Percentage discount applied to the food subtotal (never the parcel
    // charge). The authoritative calculation lives in utils/discount.js.
    discount: {
      enabled: { type: Boolean, default: false },
      percent: { type: Number, default: 0, min: 0, max: 100 },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    disabledAt: {
      type: Date,
      default: null,
    },

    // IANA timezone used for the shop's daily inventory reset and business
    // date. The app currently operates in IST; an unset or invalid value falls
    // back to Asia/Kolkata (utils/inventory-reset.js) rather than the server's
    // local timezone.
    timezone: {
      type: String,
      default: "Asia/Kolkata",
      trim: true,
    },
    // Local time (HH:MM in Shop.timezone) at which current stock is restored
    // to each item's default stock. Defaults to midnight.
    inventoryResetTime: {
      type: String,
      default: "00:00",
      trim: true,
    },

    // Additive per-category daily time windows, e.g.
    // [{ category: "Breakfast", startTime: "08:00", endTime: "11:00" }].
    // Times are "HH:MM" in IST; an empty list means every category is always
    // available. Enforced on the student menu, cart add and checkout
    // (utils/category-timings.js).
    categoryTimings: [
      {
        _id: false,
        category: { type: String, trim: true },
        startTime: { type: String, trim: true },
        endTime: { type: String, trim: true },
      },
    ],

    parcelChargeEnabled: {
      type: Boolean,
      default: false,
    },
    parcelCharge: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Off-campus delivery settings. `deliveryFeePaise` is stored in integer
    // paise; the vendor form accepts rupees and converts with utils/money.js.
    deliveryEnabled: {
      type: Boolean,
      default: false,
    },
    deliveryFeePaise: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Optional daily delivery window as 24-hour "HH:MM" strings in IST.
    // Both empty means delivery is allowed at any time while enabled.
    deliveryStartTime: {
      type: String,
      default: "",
      trim: true,
    },
    deliveryEndTime: {
      type: String,
      default: "",
      trim: true,
    },
  },
  { timestamps: true },
);

for (const hook of ["save", "updateOne", "updateMany", "findOneAndUpdate", "findOneAndDelete", "deleteOne", "deleteMany", "insertMany", "bulkWrite"]) {
  shopSchema.post(hook, () => cacheBump());
}

export const Shop = mongoose.model("Shop", shopSchema);
