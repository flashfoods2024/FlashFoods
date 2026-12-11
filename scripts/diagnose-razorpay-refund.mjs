// Temporary READ-ONLY diagnostic. Do not commit.
// Surfaces the raw Razorpay rejection for one payment and correlates it with
// the owning shop's credential configuration and timestamps.
//
// Read-only guarantees: Mongoose connect + .find/.findById/.lean() only, no
// save/update; Razorpay `payments.fetch` only, never `payments.refund`.
// Secrets are masked in every printed line.

import "dotenv/config";
import mongoose from "mongoose";
import Razorpay from "razorpay";
import { createRazorpayFromShop } from "../config/razorpay.js";

const PAYMENT_ID = "pay_UAjuNSGdFbUSb0";

const knownSecrets = [
  process.env.RAZORPAY_KEY_ID,
  process.env.RAZORPAY_KEY_SECRET,
  process.env.RAZORPAY_WEBHOOK_SECRET,
  process.env.RAZORPAY_TEST_KEY_ID,
  process.env.RAZORPAY_TEST_KEY_SECRET,
].filter(Boolean);

function maskKey(keyId) {
  if (!keyId) return "<empty>";
  if (keyId.length <= 8) return keyId[0] + "***";
  return `${keyId.slice(0, 8)}…${keyId.slice(-4)} (len ${keyId.length})`;
}
function maskSecret(secret) {
  if (!secret) return "<empty>";
  return `****** (len ${secret.length})`;
}
function redact(str) {
  let s = String(str);
  for (const secret of knownSecrets) {
    if (secret) s = s.split(secret).join("[REDACTED]");
  }
  return s;
}
const log = (...args) => console.log(...args.map((a) => redact(a)));

async function fetchPayment(keyId, keySecret, label) {
  const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
  try {
    const p = await instance.payments.fetch(PAYMENT_ID);
    log(`\n[${label}] key=${maskKey(keyId)} => FETCH OK`);
    log(`  entity=${p.entity} status=${p.status} amount=${p.amount} (paise) currency=${p.currency}`);
    log(`  amount_refunded=${p.amount_refunded} refund_status=${p.refund_status ?? "<none>"} captured=${p.captured}`);
    return { ok: true, payment: p };
  } catch (err) {
    const e = err?.error || {};
    log(`\n[${label}] key=${maskKey(keyId)} => FETCH REJECTED`);
    log(`  message: ${err?.message}`);
    log(`  code: ${e.code ?? "<none>"}`);
    log(`  description: ${e.description ?? "<none>"}`);
    log(`  statusCode: ${e.statusCode ?? "<none>"}`);
    log(`  field: ${e.field ?? "<none>"}  source: ${e.source ?? "<none>"}`);
    log(`  reason: ${e.reason ?? "<none>"}`);
    return { ok: false, error: err };
  }
}

async function main() {
  const uri = process.env.MONGO_URI;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;

  const orderCol = db.collection("orders");

  const byPayment = await orderCol.findOne({ razorpayPaymentId: PAYMENT_ID });
  const byShortId = await orderCol.findOne({ _id: /cdf9ad$/i });

  log("==============================================================");
  log("ORDER #CDF9AD (shortId = last 6 hex of _id, uppercased)");
  log("==============================================================");
  log(`match by razorpayPaymentId: ${byPayment ? String(byPayment._id) : "NOT FOUND"}`);
  log(`match by _id ~/cdf9ad$/i   : ${byShortId ? String(byShortId._id) : "NOT FOUND"}`);
  log(`same document? ${byPayment && byShortId && String(byPayment._id) === String(byShortId._id) ? "YES" : "NO"}`);

  const order = byPayment || byShortId;
  if (!order) {
    log("No order found — cannot correlate. Stopping.");
    await mongoose.disconnect();
    return;
  }

  log("\n--- order fields (masked) ---");
  log(`_id=${String(order._id)}  shortId=${String(order._id).slice(-6).toUpperCase()}`);
  log(`shop=${String(order.shop)}  status=${order.status}`);
  log(`razorpayPaymentId=${order.razorpayPaymentId}`);
  log(`razorpayOrderId=${order.razorpayOrderId}`);
  log(`gatewayTxnId=${order.gatewayTxnId ?? "<none>"}`);
  log(`amountChargedPaise=${order.amountChargedPaise}  total=${order.total}`);
  log(`paymentNote=${order.paymentNote}  paymentConfirmedVia=${order.paymentConfirmedVia || "<empty>"}`);
  log(`refundStatus=${order.refundStatus}  refundId=${order.refundId || "<empty>"}`);
  log(`refundProcessedAt=${order.refundProcessedAt || "<none>"}`);
  log(`createdAt=${order.createdAt?.toISOString()}  updatedAt=${order.updatedAt?.toISOString()}`);
  log(`paymentAttempts=${(order.paymentAttempts || []).length}`);

  const shopCol = db.collection("shops");
  const shop = await shopCol.findOne({ _id: order.shop });
  if (!shop) {
    log("Shop document not found. Stopping.");
    await mongoose.disconnect();
    return;
  }

  log("\n--- shop credential state (masked) ---");
  log(`_id=${String(shop._id)}  name=${shop.name}  slug=${shop.slug}`);
  log(`paymentGateway=${shop.paymentGateway}  paymentConfigured=${shop.paymentConfigured}`);
  const rzp = shop.paymentSettings?.razorpay || {};
  log(`razorpay.keyId      = ${maskKey(rzp.keyId)}`);
  log(`razorpay.keySecret  = ${maskSecret(rzp.keySecret)}`);
  log(`razorpay.webhookSecret = ${maskSecret(rzp.webhookSecret)}`);
  log(`createdAt=${shop.createdAt?.toISOString()}`);
  log(`updatedAt=${shop.updatedAt?.toISOString()}  (last doc update; schema has no per-field credential timestamp)`);

  const platformKeyId = process.env.RAZORPAY_KEY_ID;
  const platformKeySecret = process.env.RAZORPAY_KEY_SECRET;

  // Resolve exactly as the app's refund path does.
  const { keyId: resolvedKeyId, keySecret: resolvedKeySecret, instance } =
    createRazorpayFromShop(shop);
  const isCustom =
    shop.paymentConfigured && rzp.keyId && rzp.keySecret ? true : false;
  log(`\ncreateRazorpayFromShop resolved: ${isCustom ? "SHOP CUSTOM keys" : "PLATFORM env keys"}`);
  log(`resolved keyId = ${maskKey(resolvedKeyId)}`);

  log("\n==============================================================");
  log(`RAW RAZORPAY FETCH for ${PAYMENT_ID} (the first call refundViaRazorpay makes)`);
  log("==============================================================");

  // 1) The credentials the app would actually use for the refund.
  await fetchPayment(resolvedKeyId, resolvedKeySecret, "APP-RESOLVED");

  // 2) The platform keys, for the account-ownership correlation.
  if (!isCustom) {
    log("\n(shop is NOT custom — platform keys are the only set; no second fetch needed)");
  } else {
    await fetchPayment(platformKeyId, platformKeySecret, "PLATFORM-ENV");
  }

  // Dry-run refund validation against the fetched payment (no write).
  log("\n==============================================================");
  log("DRY-RUN REFUND VALIDATION (no refund is executed)");
  log("==============================================================");
  const amountToRefund = Number(order.amountChargedPaise);
  log(`order.amountChargedPaise (full refund would request) = ${amountToRefund} paise`);
  for (const label of isCustom ? ["APP-RESOLVED", "PLATFORM-ENV"] : ["APP-RESOLVED"]) {
    const r = await fetchPayment(
      label === "APP-RESOLVED" ? resolvedKeyId : platformKeyId,
      label === "APP-RESOLVED" ? resolvedKeySecret : platformKeySecret,
      `${label} (re-fetch for dry-run)`,
    );
    if (r.ok) {
      const p = r.payment;
      if (p.status !== "captured") {
        log(`[${label}] refund would FAIL: status=${p.status} (only "captured" is refundable)`);
      } else {
        const refundable = (Number(p.amount) || 0) - (Number(p.amount_refunded) || 0);
        if (Number.isFinite(amountToRefund) && amountToRefund > refundable) {
          log(`[${label}] refund would FAIL: amount ${amountToRefund} > refundable ${refundable} (already refunded ${p.amount_refunded})`);
        } else {
          log(`[${label}] refund WOULD BE ACCEPTED (captured, amount ${amountToRefund} <= refundable ${refundable})`);
        }
      }
    } else {
      log(`[${label}] refund would FAIL at fetch step (payment not resolvable under these credentials).`);
    }
  }

  await mongoose.disconnect();
  log("\nDone. Read-only; no writes, no refund executed.");
}

main().catch((e) => {
  console.error("DIAGNOSTIC FAILED:", redact(e?.message || e));
  process.exitCode = 1;
});
