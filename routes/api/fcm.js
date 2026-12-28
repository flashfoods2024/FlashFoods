import { Router } from "express";
import { requireAuth, requireStudent, requireVendor } from "../../middleware/auth.js";
import { FcmToken } from "../../models/FcmToken.js";

export const fcmRouter = Router();

fcmRouter.use(requireAuth);

function tokenPrefix(token) {
  return String(token).slice(0, 8);
}

fcmRouter.post("/register", requireVendor, async (req, res) => {
  try {
    const { token, deviceInfo } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "Token is required." });
    }

    const ownedByOther = await FcmToken.exists({
      token,
      vendorId: { $ne: req.user._id },
    });
    if (ownedByOther) {
      return res
        .status(409)
        .json({ error: "Token is already registered to another account." });
    }

    const existed = await FcmToken.exists({ token });
    await FcmToken.findOneAndUpdate(
      { token, vendorId: req.user._id },
      {
        $set: {
          deviceInfo: typeof deviceInfo === "string" ? deviceInfo : "",
          lastSeenAt: new Date(),
          failCount: 0,
          lastFailureAt: null,
        },
        $setOnInsert: { token, vendorId: req.user._id },
        $unset: { customerId: "" },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    // Only the latest token for this vendor should receive alerts.
    await FcmToken.deleteMany({ vendorId: req.user._id, token: { $ne: token } });

    console.log(`[FCM] register role=vendor user=${req.user._id} token=${tokenPrefix(token)} idempotent=${!!existed}`);
    res.json({ success: true });
  } catch (err) {
    console.error("FCM register error:", err);
    res.status(500).json({ error: "Failed to register device." });
  }
});

fcmRouter.post("/unregister", requireVendor, async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "Token is required." });
    }

    await FcmToken.deleteOne({ token, vendorId: req.user._id });

    res.json({ success: true });
  } catch (err) {
    console.error("FCM unregister error:", err);
    res.status(500).json({ error: "Failed to unregister device." });
  }
});

// F06.5 — student device registration for order-ready notifications.
// Mirrors the vendor endpoints above, scoped to the calling student
// (customerId) instead of a vendor. Vendor behaviour is unchanged.
fcmRouter.post("/student/register", requireStudent, async (req, res) => {
  try {
    const { token, deviceInfo } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "Token is required." });
    }

    const existing = await FcmToken.findOne({ token }).lean();
    if (
      existing &&
      existing.customerId &&
      String(existing.customerId) !== String(req.user._id)
    ) {
      return res
        .status(409)
        .json({ error: "Token is already registered to another account." });
    }

    // Shared device switched from a vendor to a student without a clean
    // logout: migrate the device token to the student so the stale vendor
    // binding cannot keep receiving new-order alerts.
    const migratedFromVendor = !!(existing && existing.vendorId);
    if (migratedFromVendor) {
      await FcmToken.deleteOne({ token });
    }

    const existed = !!existing && !migratedFromVendor;
    await FcmToken.findOneAndUpdate(
      { token, customerId: req.user._id },
      {
        $set: {
          deviceInfo: typeof deviceInfo === "string" ? deviceInfo : "",
          lastSeenAt: new Date(),
          failCount: 0,
          lastFailureAt: null,
        },
        $setOnInsert: { token, customerId: req.user._id },
        $unset: { vendorId: "" },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    // Only the latest token for this student should receive order-ready alerts.
    await FcmToken.deleteMany({ customerId: req.user._id, token: { $ne: token } });

    console.log(
      `[FCM] register role=student user=${req.user._id} token=${tokenPrefix(token)} idempotent=${existed}${migratedFromVendor ? " migratedFrom=vendor" : ""}`,
    );
    res.json({ success: true });
  } catch (err) {
    console.error("FCM student register error:", err);
    res.status(500).json({ error: "Failed to register device." });
  }
});

fcmRouter.post("/student/unregister", requireStudent, async (req, res) => {
  try {
    const { token } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({ error: "Token is required." });
    }

    await FcmToken.deleteOne({ token, customerId: req.user._id });

    res.json({ success: true });
  } catch (err) {
    console.error("FCM student unregister error:", err);
    res.status(500).json({ error: "Failed to unregister device." });
  }
});
