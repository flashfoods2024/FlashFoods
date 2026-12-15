import mongoose from "mongoose";

const orderItemSchema = new mongoose.Schema(
  {
    menuItem: { type: mongoose.Schema.Types.ObjectId, ref: "MenuItem" },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ["active", "removed"],
      default: "active",
    },
    variantId: { type: Number, default: null },
    variantName: { type: String, default: null },
    variantPrice: { type: Number, default: null },
    // Snapshot of the item's preparation time at order-creation time. Later
    // menu edits must never rewrite this historical value.
    prepTimeMinutes: { type: Number, default: null, min: 1, max: 240 },
  },
  { _id: false },
);

const inventoryReservationItemSchema = new mongoose.Schema(
  {
    menuItem: { type: mongoose.Schema.Types.ObjectId, ref: "MenuItem", required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const inventoryReservationSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["none", "reserved", "releasing", "released", "consuming", "consumed"],
      default: "none",
    },
    items: { type: [inventoryReservationItemSchema], default: [] },
    reservedAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
    consumedAt: { type: Date, default: null },
  },
  { _id: false },
);

// Direct-stock ledger for confirmed orders. This is the active inventory
// record; inventoryReservation remains only for historical audit data.
const inventoryDeductionItemSchema = new mongoose.Schema(
  {
    menuItem: { type: mongoose.Schema.Types.ObjectId, ref: "MenuItem", required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const inventoryDeductionSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["none", "deducting", "deducted", "restoring", "restored"],
      default: "none",
    },
    items: { type: [inventoryDeductionItemSchema], default: [] },
    deductedAt: { type: Date, default: null },
    restoredAt: { type: Date, default: null },
  },
  { _id: false },
);

const deliveryAddressSchema = new mongoose.Schema(
  {
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    landmark: { type: String, default: "" },
    addressLabel: { type: String, default: "" },
    source: {
      type: String,
      enum: ["pin", "geolocation", "text"],
      default: "text",
    },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    shop: { type: mongoose.Schema.Types.ObjectId, ref: "Shop", required: true },
    items: { type: [orderItemSchema], required: true },
    orderType: {
      type: String,
      enum: ["parcel", "dinein"],
      default: "dinein",
    },
    parcelCharge: { type: Number, default: 0, min: 0 },
    // Fulfillment: pickup at the counter (default, all historical orders) or
    // off-campus delivery. Additive fields: historical documents read as
    // pickup with a zero delivery fee and no address.
    fulfillmentType: {
      type: String,
      enum: ["pickup", "delivery"],
      default: "pickup",
    },
    deliveryFeePaise: { type: Number, default: 0, min: 0 },
    deliveryAddress: { type: deliveryAddressSchema },
    // Snapshot of the vendor discount applied at order time (food subtotal only).
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    discountAmountPaise: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },

    pickupTime: {
      type: Date,
      default: null,
      index: true,
    },

    // Acceptance-time snapshot; pickupTime remains the durable schedule.
    orderAutomation: {
      autoReadyAtPickupTime: { type: Boolean, default: false },
    },

    pickupReminderSent: { type: Boolean, default: false },

    collectedAt: {
      type: Date,
      default: null,
    },

    // F07: which credential closed the pickup. Null until collection.
    pickupMethod: {
      type: String,
      enum: ["qr", "otp", "manual", "daily_number"],
      default: null,
    },

    status: {
      type: String,
      enum: [
        "pending_payment",
        "paid",
        "accepted",
        "ready_for_pickup",
        "out_for_delivery",
        "completed",
        "cancelled",
      ],
      default: "pending_payment",
    },

    pickupOtp: { type: String, required: true },

    // Per-vendor, per-day sequential pickup number (001, 002, …) cut on
    // Asia/Kolkata business dates. Absent (never null) on historical orders
    // created before numbering existed; display falls back to the short id.
    dailyOrderNumber: { type: Number, min: 1 },
    dailyOrderDate: { type: String },

    // Client-supplied idempotency key for one logical checkout attempt.
    // Absent unless the checkout client sent one; retries of the same attempt
    // reuse the existing pending order instead of creating a duplicate.
    checkoutAttemptId: { type: String },

    paymentNote: { type: String, default: "pending" },
    transactionId: { type: String, default: "" },

    // Razorpay identifiers persisted at order-creation time so webhooks
    // can reliably map an event back to an existing order.
    razorpayOrderId: { type: String },
    razorpayPaymentId: { type: String, default: "" },

    // Last Razorpay webhook event id processed for this order.
    // Used to make webhook delivery idempotent (no duplicate processing).
    webhookEventId: { type: String, default: "" },

    // Individual Razorpay payment attempts made against this order's Razorpay
    // order id. A failed attempt is history, never the order's state: Razorpay
    // allows another attempt on the same order (UPI retries routinely emit
    // `payment.failed` and then `payment.captured`), so the order stays
    // `pending_payment` and the attempt is appended here instead. Bounded to
    // the 10 most recent attempts.
    paymentAttempts: [
      {
        paymentId: { type: String, default: "" },
        status: { type: String, default: "" },
        at: { type: Date, default: null },
        errorCode: { type: String, default: "" },
        errorDescription: { type: String, default: "" },
        source: { type: String, default: "webhook" },
        eventId: { type: String, default: "" },
      },
    ],

    // Generic gateway transaction reference for non-Razorpay gateways
    // (e.g. Easebuzz). Lets the pending-order tracking pattern be reused
    // without overloading the Razorpay-specific identifier fields.
    gatewayTxnId: { type: String },

    readyAt: { type: Date, default: null },

    refundStatus: {
      type: String,
      enum: ["none", "pending", "completed", "failed"],
      default: "none",
    },

    // Gateway refund reference, persisted for audit/reconciliation.
    refundId: { type: String, default: "" },

    // When the refund reached a terminal state (completed or failed).
    refundProcessedAt: { type: Date, default: null },

    // Authoritative amount actually captured by the gateway, in integer paise.
    // Set when an order transitions to `paid`; refund math must use this value
    // rather than the mutable `total`.
    amountChargedPaise: { type: Number, default: null },

    // Which channel confirmed the payment. The database is authoritative; this
    // field only records how the confirmation arrived.
    paymentConfirmedVia: {
      type: String,
      enum: ["", "browser_verify", "webhook", "reconciliation"],
      default: "",
    },

    // Tracked recovery case for captured money that could not become a fulfilled
    // order: a late capture awaiting refund, an in-flight refund, or a case that
    // needs a human. A captured payment must never disappear without one of these.
    paymentRecovery: {
      state: {
        type: String,
        enum: ["none", "recovering", "refund_pending", "refunded", "manual_review"],
        default: "none",
      },
      reason: { type: String, default: "" },
      amountPaise: { type: Number, default: null },
      detectedAt: { type: Date, default: null },
      resolvedAt: { type: Date, default: null },
      refundAttemptedAt: { type: Date, default: null },
      lastError: { type: String, default: "" },
    },

    // Gateway reconciliation ledger: how often the payment state was checked and
    // when the next bounded retry is due.
    paymentReconciliation: {
      attempts: { type: Number, default: 0, min: 0 },
      lastAttemptAt: { type: Date, default: null },
      nextAttemptAt: { type: Date, default: null },
      lastResult: { type: String, default: "" },
      lastError: { type: String, default: "" },
    },

    // Deprecated reservation snapshot. Historical records remain auditable,
    // but this field no longer affects stock, availability or orderability.
    inventoryReservation: {
      type: inventoryReservationSchema,
    },

    // Active direct-stock ledger. Confirmation creates the deduction once;
    // eligible cancellation/adjustment restores it once.
    inventoryDeduction: {
      type: inventoryDeductionSchema,
      default: () => ({ status: "none", items: [] }),
    },

    // Adjustment fields — populated when vendor removes items from a paid/accepted order
    originalTotal: { type: Number },
    updatedTotal: { type: Number },
    refundAmount: { type: Number },
    adjustedAt: { type: Date },
    adjustedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    cancellationActor: { type: String, default: null },
    adjustmentReason: {
      type: String,
      enum: ["Out of Stock", "Preparation Issue", "Ingredient Unavailable", "Kitchen Issue", "Other"],
    },
  },
  { timestamps: true },
);

orderSchema.index({ shop: 1, pickupOtp: 1 });
orderSchema.index({ shop: 1, status: 1 });
orderSchema.index({ shop: 1, "inventoryReservation.status": 1 });
orderSchema.index({ customer: 1, createdAt: -1 });

// Analytics: status-first scan for completed-only aggregates over a date range.
orderSchema.index({ status: 1, createdAt: 1 });
// Analytics: per-shop aggregates over a date range.
orderSchema.index({ shop: 1, createdAt: 1 });

// New index for priority ordering
orderSchema.index({ shop: 1, pickupTime: 1, createdAt: 1 });
// Due automatic-readiness sweeps: equality on status/opt-in, range on pickupTime.
orderSchema.index({ status: 1, "orderAutomation.autoReadyAtPickupTime": 1, pickupTime: 1 });

// Fast, unique lookup by Razorpay order id for webhook + verify flows.
// Sparse so existing/mock orders without a razorpayOrderId are unaffected.
orderSchema.index({ razorpayOrderId: 1 }, { unique: true, sparse: true });

// Lookup by generic gateway transaction id (Easebuzz and future gateways).
orderSchema.index({ gatewayTxnId: 1 }, { unique: true, sparse: true });

// Per-vendor daily-number lookup for pickup verification. Partial (not
// sparse): only orders carrying valid assigned numbering fields are indexed,
// so historical orders without them can never collide or be matched.
orderSchema.index(
  { shop: 1, dailyOrderDate: 1, dailyOrderNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      dailyOrderDate: { $type: "string" },
      dailyOrderNumber: { $type: "number" },
    },
  },
);

// Daily queue scan for one shop and business date.
orderSchema.index({ shop: 1, dailyOrderDate: 1, status: 1 });

// Checkout-attempt idempotency: single-field sparse skips keyless historical
// orders, so only keyed checkouts participate in duplicate protection.
orderSchema.index({ checkoutAttemptId: 1 }, { unique: true, sparse: true });

export const Order = mongoose.model("Order", orderSchema);
