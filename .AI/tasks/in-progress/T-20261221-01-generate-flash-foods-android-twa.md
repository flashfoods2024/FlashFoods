# T-20261221-01: Generate Flash Foods Android TWA

Status: in-progress (project and artifacts pushed; live-domain verification pending)
Plan: `.AI\plans\active/generate-flash-foods-android-twa-2026-12-21.md`

## Requirement

Create a Google Bubblewrap Trusted Web Activity for https://flashfoods.in with package ID in.flashfoods.app and app label Flash Foods, preserve the existing website, publish Digital Asset Links configuration, and produce a locally signed testing APK and Play upload AAB with build/publishing instructions.

## Completed

- Generated the Bubblewrap Android TWA project, local upload key, signed APK, and signed AAB.
- Added the Digital Asset Links JSON and an Express route that serves the dot-directory file.
- Added build, signing-key custody, deployment, and Play release instructions.
- Pushed the project and signed APK/AAB to `feature/flash-foods-android-twa` in commits `16d6b42` and `4e835ce`.
- Installed and launched the APK on the user's Samsung SM-M515F phone; Chrome's TWA/custom-tab activity opened.
- `node --test tests/unit/asset-links.test.js`: passed (1/1).
- JavaScript syntax checks and APK/AAB signature verification passed.

## Pending

- Deploy the website changes and verify the live association URL. It was returning 404 before deployment; until verified, Chrome may show browser controls.
- Add the Play App Signing fingerprint after Play Console enrollment.

The orchestrator smoke check was attempted but reports whitespace in the pre-existing `.AI/Reports/testing/verify-2026-12-16.md` and flags CRLF on changed Windows files. A targeted whitespace check excluding the pre-existing report and treating CRLF correctly passed.

The APK is committed in the feature branch at `android/flashfoods-twa/app-release-signed.apk`; the AAB is at `android/flashfoods-twa/app-release-bundle.aab`. Never commit `android/flashfoods-twa/keys/` or disclose signing credentials. This TWA deliberately loads the hosted website; it is not a native app rewrite.
