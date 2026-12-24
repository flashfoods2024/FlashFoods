package in.flashfoods.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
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
    private static final String STUDENT_CHANNEL_ID = "flashfoods_student_order_ready_v2";
    private static final String STUDENT_CHANNEL_NAME = "Order ready heads-up";
    private static final int BRAND_COLOR = 0xFFFF6B00;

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

    private static boolean isStudentOrderReady(Notification notification, String tag) {
        if (tag != null && tag.contains("order-ready-")) return true;
        if (notification == null) return false;
        Bundle extras = notification.extras;
        if (extras == null) return false;
        CharSequence title = extras.getCharSequence(Notification.EXTRA_TITLE);
        return title != null && "Order Ready".equals(title.toString());
    }

    private void ensureStudentChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(STUDENT_CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
                STUDENT_CHANNEL_ID,
                STUDENT_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Order ready heads-up with one-shot sound");
        AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        channel.setSound(android.provider.Settings.System.DEFAULT_NOTIFICATION_URI, attributes);
        channel.enableVibration(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    private void applyBranding(Notification.Builder builder) {
        // recoverBuilder uses Chrome's context, so pass an Icon bound to our
        // package instead of letting the builder resolve the drawable in Chrome.
        builder.setSmallIcon(Icon.createWithResource(this, R.drawable.ic_flashfoods_small));
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inScaled = false;
        builder.setLargeIcon(BitmapFactory.decodeResource(
                getResources(), R.drawable.flashfoods_logo, options));
        builder.setColor(BRAND_COLOR);
    }

    @Override
    public int onGetSmallIconId() {
        return R.drawable.ic_flashfoods_small;
    }

    @Override
    public boolean onNotifyNotificationWithChannel(String tag, int id,
            Notification notification, String channelName) {
        boolean vendorNewOrder = isVendorNewOrder(notification, tag);
        boolean studentOrderReady = !vendorNewOrder && isStudentOrderReady(notification, tag);
        Log.i(LOG_TAG, "notify tag=" + tag + " id=" + id
                + " channel=" + channelName + " vendorNewOrder=" + vendorNewOrder
                + " studentOrderReady=" + studentOrderReady);

        if (studentOrderReady) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null || !manager.areNotificationsEnabled()) return false;
            Notification.Builder builder = Notification.Builder.recoverBuilder(this, notification);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ensureStudentChannel();
                NotificationChannel channel = manager.getNotificationChannel(STUDENT_CHANNEL_ID);
                if (channel == null || channel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    return false;
                }
                builder.setChannelId(STUDENT_CHANNEL_ID);
            }
            builder.setPriority(Notification.PRIORITY_HIGH);
            builder.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
            builder.setAutoCancel(true);
            builder.setVisibility(Notification.VISIBILITY_PUBLIC);
            builder.setOnlyAlertOnce(false);
            builder.setGroupAlertBehavior(Notification.GROUP_ALERT_ALL);
            applyBranding(builder);
            Notification ready = builder.build();
            ready.flags &= ~Notification.FLAG_INSISTENT;
            ready.flags &= ~Notification.FLAG_ONLY_ALERT_ONCE;
            manager.notify(tag, id, ready);
            return true;
        }

        if (!vendorNewOrder) {
            // All other notifications stay one-shot with the default channel.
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
        applyBranding(builder);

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
