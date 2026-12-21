package in.flashfoods.app;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.view.View;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String START_URL = "https://flashfoods.in/";
    private static final int LOCATION_PERMISSION_REQUEST = 101;
    private static final int MEDIA_PERMISSION_REQUEST = 102;
    private static final int FILE_CHOOSER_REQUEST = 103;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private GeolocationPermissions.Callback geolocationCallback;
    private String geolocationOrigin;
    private PermissionRequest pendingPermissionRequest;
    private static boolean appInForeground;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);
        webView.addJavascriptInterface(
                new FlashFoodsNativeBridge(),
                "FlashFoodsNative");
        configureWebView();
        requestRuntimePermissions();
        webView.loadUrl(START_URL);
    }

    public static boolean isAppInForeground() {
        return appInForeground;
    }

    private final class FlashFoodsNativeBridge {
        @JavascriptInterface
        public void getFcmToken(String callbackName) {
            if (!"window.__flashfoodsNativeFcmToken".equals(callbackName)) {
                return;
            }
            FirebaseMessaging.getInstance().getToken()
                    .addOnCompleteListener(task -> {
                        if (!task.isSuccessful() || task.getResult() == null) {
                            Log.e(
                                    "FlashFoodsNative",
                                    "FCM token retrieval failed",
                                    task.getException());
                            return;
                        }
                        String token = task.getResult();
                        Log.i("FlashFoodsNative", "FCM token retrieved");
                        runOnUiThread(() -> webView.evaluateJavascript(
                                callbackName + "(" + JSONObject.quote(token) + ")",
                                null));
                    });
        }

        @JavascriptInterface
        public void showVendorNotification(String title, String body, String orderId) {
            FlashFoodsNotification.showOrderNotification(
                    getApplicationContext(),
                    title,
                    body,
                    true,
                    orderId);
        }

        @JavascriptInterface
        public void cancelVendorNotification(String orderId) {
            FlashFoodsNotification.cancelNotification(
                    getApplicationContext(),
                    orderId);
        }
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUserAgentString(settings.getUserAgentString() + " FlashFoodsAndroid");

        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isFlashFoodsOrigin(url)) {
                    Log.i("FlashFoodsNative", "Preparing role notification registration");
                    view.evaluateJavascript(
                            "(function(){"
                                    + "window.__flashfoodsNativeFcmToken=function(token){"
                                    + "var url=window.__FCM_REGISTER_URL__; "
                                    + "if(!url)return; "
                                    + "fetch(url,{method:'POST',credentials:'same-origin',"
                                    + "headers:{'Content-Type':'application/json'},"
                                    + "body:JSON.stringify({token:token,"
                                    + "deviceInfo:'Android app'})}).catch(function(){});"
                                    + "};"
                                    + "if(window.FlashFoodsNative){"
                                    + "FlashFoodsNative.getFcmToken("
                                    + "'window.__flashfoodsNativeFcmToken');"
                                    + "}"
                                    + "})()",
                            null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                view.loadUrl(request.getUrl().toString());
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                view.loadUrl(url);
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(
                    String origin,
                    GeolocationPermissions.Callback callback) {
                if (!isFlashFoodsOrigin(origin)) {
                    callback.invoke(origin, false, false);
                    return;
                }
                geolocationOrigin = origin;
                geolocationCallback = callback;
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    geolocationCallback = null;
                    geolocationOrigin = null;
                } else {
                    requestPermissions(
                            new String[]{
                                    Manifest.permission.ACCESS_FINE_LOCATION,
                                    Manifest.permission.ACCESS_COARSE_LOCATION
                            },
                            LOCATION_PERMISSION_REQUEST);
                }
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (!isFlashFoodsOrigin(request.getOrigin().toString())) {
                    request.deny();
                    return;
                }
                pendingPermissionRequest = request;
                if (hasMediaPermission()) {
                    request.grant(request.getResources());
                    pendingPermissionRequest = null;
                } else {
                    requestPermissions(
                            new String[]{
                                    Manifest.permission.CAMERA,
                                    Manifest.permission.RECORD_AUDIO
                            },
                            MEDIA_PERMISSION_REQUEST);
                }
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = params.createIntent();
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(Intent.createChooser(intent, "Choose file"), FILE_CHOOSER_REQUEST);
                return true;
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setMimeType(mimeType);
            request.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS,
                    URLUtil.guessFileName(url, contentDisposition, mimeType));
            DownloadManager manager =
                    (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (manager != null) {
                manager.enqueue(request);
            }
        });
    }

    private boolean isFlashFoodsOrigin(String origin) {
        Uri uri = Uri.parse(origin);
        return "https".equals(uri.getScheme())
                && ("flashfoods.in".equals(uri.getHost())
                || "www.flashfoods.in".equals(uri.getHost()));
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasMediaPermission() {
        return checkSelfPermission(Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void requestRuntimePermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    104);
        }
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            String[] permissions,
            int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == LOCATION_PERMISSION_REQUEST
                && geolocationCallback != null) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            geolocationCallback.invoke(geolocationOrigin, granted, false);
            geolocationCallback = null;
            geolocationOrigin = null;
        } else if (requestCode == MEDIA_PERMISSION_REQUEST
                && pendingPermissionRequest != null) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                pendingPermissionRequest.grant(pendingPermissionRequest.getResources());
            } else {
                pendingPermissionRequest.deny();
            }
            pendingPermissionRequest = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST || filePathCallback == null) {
            return;
        }
        Uri[] results = null;
        if (resultCode == Activity.RESULT_OK && data != null) {
            String dataString = data.getDataString();
            ClipData clipData = data.getClipData();
            if (clipData != null) {
                results = new Uri[clipData.getItemCount()];
                for (int i = 0; i < clipData.getItemCount(); i++) {
                    results[i] = clipData.getItemAt(i).getUri();
                }
            } else if (dataString != null) {
                results = new Uri[]{Uri.parse(dataString)};
            }
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        webView.onPause();
        appInForeground = false;
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        appInForeground = true;
        FlashFoodsNotification.stopVendorRinging();
        webView.onResume();
    }

    @Override
    protected void onDestroy() {
        webView.destroy();
        super.onDestroy();
    }
}
