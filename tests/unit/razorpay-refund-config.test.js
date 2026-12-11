import test from "node:test";
import assert from "node:assert/strict";
import { maskKeyId, createRazorpayForRefund } from "../../config/razorpay.js";

function shop(overrides = {}) {
  return {
    paymentConfigured: true,
    paymentSettings: {
      razorpay: {
        keyId: "rzp_live_AbCdEfGh0xJa",
        keySecret: "secret_1234567890",
        webhookSecret: "whsec_abc",
      },
    },
    ...overrides,
  };
}

test("maskKeyId hides the middle of a key id", () => {
  assert.equal(maskKeyId("rzp_live_AbCdEfGh0xJa"), "rzp_live…0xJa");
  assert.equal(maskKeyId(""), "<empty>");
  assert.equal(maskKeyId(undefined), "<empty>");
  assert.equal(maskKeyId("short"), "s***");
});

test("createRazorpayForRefund uses the shop's own credentials", () => {
  const { keyId, keySecret } = createRazorpayForRefund(shop());
  assert.equal(keyId, "rzp_live_AbCdEfGh0xJa");
  assert.equal(keySecret, "secret_1234567890");
});

test("createRazorpayForRefund throws instead of falling back to platform keys", () => {
  assert.throws(
    () => createRazorpayForRefund(shop({ paymentConfigured: false })),
    /refusing to refund with platform keys/i,
  );
  assert.throws(
    () =>
      createRazorpayForRefund(
        shop({ paymentSettings: { razorpay: { keyId: "", keySecret: "" } } }),
      ),
    /refusing to refund with platform keys/i,
  );
  assert.throws(
    () => createRazorpayForRefund(null),
    /refusing to refund with platform keys/i,
  );
});
