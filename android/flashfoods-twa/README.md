# Flash Foods Android TWA

This is the Google Bubblewrap-generated Trusted Web Activity (TWA) project for
the existing site at <https://flashfoods.in/>. The app opens the hosted website;
it does not bundle or rebuild the website and is not a WebView app.

## App configuration

- Display name: **Flash Foods**
- Application ID: **`in.flashfoods.app`** (permanent Play Store identity)
- Start URL: `https://flashfoods.in/`
- Web manifest: `https://flashfoods.in/manifest.json`
- Launcher and splash artwork: existing hosted 512×512 `/icon.png`
- Status bar: `#ff7a00`; splash background: `#ffffff`
- Display mode: `standalone`. A verified TWA hides Chrome's address bar while
  retaining Android's status/navigation bars. Immersive Android fullscreen is
  intentionally not enabled.
- Bubblewrap delegates web notifications and location requests used by the
  existing site. The TWA uses Chrome for HTTPS networking, so no WebView or
  app-side network stack is required.

## Build a signed APK and AAB (Windows)

Install Node.js 18+, JDK 17, Android SDK Platform Tools, Android SDK Build Tools,
and Android command-line tools. Keep `ANDROID_HOME` pointed at the SDK root.
Bubblewrap 1.28.1 requires JDK 17. Configure Bubblewrap once if needed:

```powershell
npx --yes @bubblewrap/cli@1.28.1 updateConfig `
  --jdkPath="C:\path\to\jdk-17" `
  --androidSdkPath="$env:ANDROID_HOME"
```

From this directory, build both signed release artifacts:

```powershell
.\build-release.ps1
```

The script decrypts the local signing password only into its process
environment, invokes Bubblewrap, and removes the environment values on exit.
Bubblewrap writes:

- `app-release-signed.apk` — signed APK for sideload/local testing.
- `app-release-bundle.aab` — signed Android App Bundle to upload as a Play
  **upload** bundle.

Install the APK on a connected device/emulator:

```powershell
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r .\app-release-signed.apk
& "$env:ANDROID_HOME\platform-tools\adb.exe" shell monkey -p in.flashfoods.app 1
```

## Digital Asset Links and TWA verification

The website serves `public/.well-known/assetlinks.json` at:

```text
https://flashfoods.in/.well-known/assetlinks.json
```

Deploy the website change before testing TWA verification. Chrome verifies the
website against the installed package ID and certificate fingerprint. Until the
file is deployed and verified, Chrome may show browser UI instead of the trusted
fullscreen TWA presentation.

The checked-in Digital Asset Links file includes the locally generated upload
certificate so the signed sideload APK can be verified. When enrolling in
Google Play App Signing, add the **App signing key certificate** SHA-256
fingerprint from Play Console to the same statement, regenerate the file with
Bubblewrap, and redeploy it. The Play App Signing certificate differs from this
project's upload certificate; adding it is required for verification of
Play-installed builds.

To regenerate Digital Asset Links after adding another fingerprint:

```powershell
npx --yes @bubblewrap/cli@1.28.1 fingerprint add <SHA-256-fingerprint> `
  --name=play-app-signing `
  --output=..\..\public\.well-known\assetlinks.json
```

Commit/deploy the updated website asset and server route. Confirm the live URL
returns HTTP 200, `Content-Type: application/json`, and the complete generated
statement.

## Play Store release steps

1. Keep `in.flashfoods.app` unchanged and create the app in Google Play Console.
2. Enroll in Play App Signing and upload `app-release-bundle.aab` to an internal
   testing track first.
3. Copy the Play App Signing certificate's SHA-256 fingerprint from Play
   Console, add it to Digital Asset Links as above, and deploy that website
   change.
4. Verify the Play-installed app opens as a TWA with no Chrome address bar.
5. Before each update, increment `appVersionCode` in `twa-manifest.json`, run
   `npx --yes @bubblewrap/cli@1.28.1 update`, then rebuild with
   `.\build-release.ps1`. Re-check generated permissions after an update.

## Signing key custody

The private upload keystore (`keys/flashfoods-upload.p12`) and its password file
(`keys/upload-password.dpapi`) are local-only and ignored by Git. The password
file is Windows DPAPI-protected for the Windows user that generated it; it is
not portable to another account or machine. Back up the keystore and maintain a
secure password-manager copy before moving machines or rebuilding the account.
Never commit either signing file or paste credentials into chat. Loss of the
upload key prevents signing updates with the same upload certificate.
