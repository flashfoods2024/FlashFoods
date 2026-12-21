package in.flashfoods.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;

public final class FlashFoodsNotification {
    private static final String VENDOR_CHANNEL_ID = "flashfoods-vendor-orders";
    private static final String STUDENT_CHANNEL_ID = "flashfoods-order-ready";
    private static MediaPlayer ringingPlayer;

    private FlashFoodsNotification() {
    }

    public static void showOrderNotification(
            Context context,
            String title,
            String body,
            boolean vendorOrder,
            String orderId) {
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }

        String channelId = vendorOrder ? VENDOR_CHANNEL_ID : STUDENT_CHANNEL_ID;
        createChannel(context, manager, channelId, vendorOrder);

        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("orderId", orderId);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                context,
                orderId.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder builder =
                new NotificationCompat.Builder(context, channelId)
                        .setSmallIcon(R.mipmap.ic_launcher)
                        .setLargeIcon(BitmapFactory.decodeResource(
                                context.getResources(),
                                R.mipmap.ic_launcher))
                        .setContentTitle(title)
                        .setContentText(body)
                        .setStyle(new NotificationCompat.BigTextStyle()
                                .setBigContentTitle(title)
                                .bigText(body))
                        .setContentIntent(pendingIntent)
                        .setAutoCancel(true)
                        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                        .setPriority(NotificationCompat.PRIORITY_HIGH)
                        .setWhen(System.currentTimeMillis());

        if (vendorOrder) {
            builder.setSilent(true);
        }

        manager.notify(orderId.hashCode(), builder.build());
    }

    public static void startVendorRinging(Context context) {
        stopVendorRinging();
        try {
            Uri ringtoneUri = RingtoneManager.getActualDefaultRingtoneUri(
                    context,
                    RingtoneManager.TYPE_RINGTONE);
            if (ringtoneUri == null) {
                return;
            }
            ringingPlayer = MediaPlayer.create(context, ringtoneUri);
            if (ringingPlayer == null) {
                return;
            }
            ringingPlayer.setLooping(true);
            ringingPlayer.start();
        } catch (RuntimeException error) {
            android.util.Log.e("FlashFoodsNotification", "Could not start vendor ringtone", error);
        }
    }

    public static void stopVendorRinging() {
        if (ringingPlayer != null) {
            try {
                if (ringingPlayer.isPlaying()) {
                    ringingPlayer.stop();
                }
            } finally {
                ringingPlayer.release();
                ringingPlayer = null;
            }
        }
    }

    public static void cancelNotification(Context context, String orderId) {
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.cancel(orderId.hashCode());
        }
        stopVendorRinging();
    }

    private static void createChannel(
            Context context,
            NotificationManager manager,
            String channelId,
            boolean vendorOrder) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }

        CharSequence name = vendorOrder ? "New vendor orders" : "Order ready";
        NotificationChannel channel =
                new NotificationChannel(
                        channelId,
                        name,
                        NotificationManager.IMPORTANCE_HIGH);
        channel.enableVibration(true);
        channel.setSound(
                vendorOrder ? null : RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                null);
        manager.createNotificationChannel(channel);
    }
}
