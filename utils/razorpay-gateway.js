// Razorpay network seam.
//
// The three payment-confirmation channels (browser verification, webhook,
// reconciliation) must share one gateway implementation. Routing every call
// through this module keeps that single implementation and lets tests replace
// the network layer without a test-only branch inside a route or service.
//
// Production code must call razorpayGateway(), never the SDK instance directly.

const defaultGateway = {
  /** Fetch a payment by id (`payments.fetch`). */
  fetchPayment: (instance, paymentId) => instance.payments.fetch(paymentId),
  /** List the payments attempted against a Razorpay order (`orders.fetchPayments`). */
  fetchOrderPayments: (instance, orderId) => instance.orders.fetchPayments(orderId),
  /** Create a refund for a captured payment (`payments.refund`). */
  refundPayment: (instance, paymentId, params) => instance.payments.refund(paymentId, params),
};

let activeGateway = defaultGateway;

export function razorpayGateway() {
  return activeGateway;
}

/** Replace the gateway in tests. Always reset in `after()`. */
export function setRazorpayGatewayForTests(gateway) {
  activeGateway = gateway || defaultGateway;
}

export function resetRazorpayGateway() {
  activeGateway = defaultGateway;
}
