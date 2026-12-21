# Flash Foods Android App

This is a standalone Android WebView app for the existing hosted website at
`https://flashfoods.in/`. It does not use Chrome browser UI, a TWA, or
Digital Asset Links.

The Android project uses `app/google-services.json` from the
`flashfoods-production` Firebase project. The private service-account JSON is
kept out of Git and is used only to configure `FIREBASE_SERVICE_ACCOUNT_KEY`
on the server.

The app loads the existing website inside the Android app shell. It preserves
the existing student, vendor, and admin role surfaces and uses the website's
existing role-specific behavior.

## Build

Run:

```powershell
.\build-release.ps1
```

The script uses the existing local upload keystore and DPAPI-protected password.
It outputs `app-release-signed.apk`.

## Permissions

- Internet: loads the hosted HTTPS website.
- Location: supports delivery checkout geolocation.
- Camera and microphone: supports QR/camera workflows.
- Notifications: allows Android notification permission.

## Role notifications

- Vendor account: receives a native new-order notification and continuous
  ringing sound while the app is in the background.
- Student account: receives a native order-ready notification with a single
  notification sound.
- Admin account: uses the same app shell and normal admin dashboard.
