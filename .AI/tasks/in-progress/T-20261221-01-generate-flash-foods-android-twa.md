# T-20261221-01: Generate Flash Foods Android TWA

Status: in-progress (local deliverables complete; runtime and live-domain checks pending)
Plan: `.AI\plans\active/generate-flash-foods-android-twa-2026-12-21.md`

## Requirement

Create a Google Bubblewrap Trusted Web Activity for https://flashfoods.in with package ID in.flashfoods.app and app label Flash Foods, preserve the existing website, publish Digital Asset Links configuration, and produce a locally signed testing APK and Play upload AAB with build/publishing instructions.

## Completed

- Generated the Bubblewrap Android TWA project, local upload key, signed APK, and signed AAB.
- Added the Digital Asset Links JSON and an Express route that serves the dot-directory file.
- Added build, signing-key custody, deployment, and Play release instructions.
- `node --test tests/unit/asset-links.test.js`: passed (1/1).
- JavaScript syntax checks and APK/AAB signature verification passed.

## Pending

- Install and launch on a device/emulator. No device or AVD is available; local AVD creation is currently blocked by malformed Android SDK package metadata.
- Deploy the website changes and verify the live association URL. It was returning 404 before deployment.
- Add the Play App Signing fingerprint after Play Console enrollment.

The orchestrator smoke check was attempted but reports whitespace in the pre-existing `.AI/Reports/testing/verify-2026-12-16.md` and flags CRLF on changed Windows files. A targeted whitespace check excluding the pre-existing report and treating CRLF correctly passed.
