import express from "express";
import mongoose from "mongoose";

import { Promotion } from "../models/Promotion.js";
import { PromotionClick } from "../models/PromotionClick.js";
import { requireDb } from "../middleware/requireDb.js";
import { activePromotionQuery, safePromotionLink } from "../utils/promotions.js";

export const promotionsRouter = express.Router();

// Public click-through for a home page promotion.
//
// The liveness check runs server-side with the same filter the home page uses,
// so a slide that expired (or was switched off) can never count a click or
// redirect anywhere. The destination is re-validated before the redirect.
promotionsRouter.get("/promotions/:id/click", requireDb, async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(404).send("Promotion not found.");
  }

  const promotion = await Promotion.findOneAndUpdate(
    { _id: id, ...activePromotionQuery() },
    { $inc: { clicks: 1 } },
    { new: true, projection: { linkUrl: 1 } },
  ).lean();

  if (!promotion) {
    return res.status(404).send("Promotion not found.");
  }

  try {
    await PromotionClick.create({
      promotion: promotion._id,
      user: req.user?._id || null,
      name: req.user?.name || "",
      email: req.user?.email || "",
      phone: req.user?.phone || "",
    });
  } catch (error) {
    console.warn(
      `[promotions] could not record click detail for ${id}:`,
      error?.message || error,
    );
  }

  return res.redirect(302, safePromotionLink(promotion.linkUrl));
});
