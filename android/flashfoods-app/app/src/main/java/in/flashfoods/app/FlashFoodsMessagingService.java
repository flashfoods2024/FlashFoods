package in.flashfoods.app;

import android.util.Log;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

public class FlashFoodsMessagingService extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        boolean vendorOrder = data.containsKey("vendorId");
        boolean orderReady = "order_ready".equals(data.get("type"));
        if (!vendorOrder && !orderReady) {
            return;
        }

        String title = data.get("title") != null
                ? data.get("title")
                : vendorOrder ? "New Order" : "Order Ready";
        String body = data.get("body") != null
                ? data.get("body")
                : vendorOrder
                    ? "A new order has been placed."
                    : "Your order is ready for pickup.";
        String orderId = data.get("orderId");
        if (orderId == null || orderId.isEmpty()) {
            orderId = "flashfoods-" + System.currentTimeMillis();
        }

        FlashFoodsNotification.showOrderNotification(
                getApplicationContext(),
                title,
                body,
                vendorOrder,
                orderId);

        if (vendorOrder && !MainActivity.isAppInForeground()) {
            FlashFoodsNotification.startVendorRinging(getApplicationContext());
        }
    }

    @Override
    public void onNewToken(String token) {
        Log.i("FlashFoodsMessaging", "FCM token refreshed");
    }
}
