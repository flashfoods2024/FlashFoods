package in.flashfoods.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;

import com.google.androidbrowserhelper.locationdelegation.LocationDelegationExtraCommandHandler;


public class DelegationService extends
        com.google.androidbrowserhelper.trusted.DelegationService {
    private static final String LOG_TAG = "FlashFoodsDelegation";
    private static final String VENDOR_CHANNEL_ID = "flashfoods_vendor_new_order_v2";
    private static final String VENDOR_OLD_CHANNEL_ID = "flashfoods_vendor_new_order_v1";
    private static final String VENDOR_CHANNEL_NAME = "New order ringing";
    private static final String VENDOR_TAG_PREFIX = "flashfoods-new-order-";

    @Override
    public void onCreate() {
        super.onCreate();

        registerExtraCommandHandler(new LocationDelegationExtraCommandHandler());
        ensureVendorChannel();
    }

    private void ensureVendorChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(VENDOR_CHANNEL_ID) != null) return;
        if (manager.getNotificationChannel(VENDOR_OLD_CHANNEL_ID) != null) {
            manager.deleteNotificationChannel(VENDOR_OLD_CHANNEL_ID);
        }
        NotificationChannel channel = new NotificationChannel(
                VENDOR_CHANNEL_ID,
                VENDOR_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Continuous ringtone for new vendor orders");
        channel.setSound(ringtoneUri(this), notificationAttributes());
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    private static AudioAttributes notificationAttributes() {
        return new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
    }

    private static Uri ringtoneUri(Context context) {
        return Uri.parse("android.resource://" + context.getPackageName() + "/"
                + R.raw.ringing_sound);
    }

    private static boolean isVendorNewOrder(Notification notification, String tag) {
        if (tag != null && tag.startsWith(VENDOR_TAG_PREFIX)) return true;
        if (notification == null) return false;
        Bundle extras = notification.extras;
        if (extras == null) return false;
        CharSequence title = extras.getCharSequence(Notification.EXTRA_TITLE);
        return title != null && "New Order".equals(title.toString());
    }

    @Override
    public boolean onNotifyNotificationWithChannel(String tag, int id,
            Notification notification, String channelName) {
        boolean vendorNewOrder = isVendorNewOrder(notification, tag);
        Log.i(LOG_TAG, "notify tag=" + tag + " id=" + id
                + " channel=" + channelName + " vendorNewOrder=" + vendorNewOrder);
        if (!vendorNewOrder) {
            // Student order-ready and all other notifications stay one-shot
            // with the default channel sound (no FLAG_INSISTENT).
            return super.onNotifyNotificationWithChannel(tag, id, notification, channelName);
        }

        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return false;

        // Chrome can deliver the same web notification through both the FCM
        // SDK auto-display and the service worker handler. Keep the active
        // ringing notification instead of replacing it (an update would
        // cancel the insistent sound).
        for (android.service.notification.StatusBarNotification active
                : manager.getActiveNotifications()) {
            if (active.getId() == id && java.util.Objects.equals(tag, active.getTag())) {
                Log.i(LOG_TAG, "notify dedup tag=" + tag + " id=" + id);
                return true;
            }
        }

        Notification.Builder builder = Notification.Builder.recoverBuilder(this, notification);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ensureVendorChannel();
            NotificationChannel channel = manager.getNotificationChannel(VENDOR_CHANNEL_ID);
            if (channel == null || channel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                return false;
            }
            builder.setChannelId(VENDOR_CHANNEL_ID);
        } else {
            builder.setSound(ringtoneUri(this), notificationAttributes());
        }

        Notification ringing = builder.build();
        ringing.flags &= ~Notification.FLAG_ONLY_ALERT_ONCE;
        ringing.flags |= Notification.FLAG_INSISTENT | Notification.FLAG_AUTO_CANCEL;
        manager.notify(tag, id, ringing);
        return true;
    }

    @Override
    public void onCancelNotification(String tag, int id) {
        Log.i(LOG_TAG, "cancel tag=" + tag + " id=" + id);
        super.onCancelNotification(tag, id);
    }
}
