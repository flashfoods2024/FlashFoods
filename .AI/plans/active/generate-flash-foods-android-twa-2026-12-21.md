# Implementation plan: Generate Flash Foods Android TWA

- Plan id: `generate-flash-foods-android-twa-2026-12-21`
- Created: 2026-12-21T00:19:36.737Z
- Status: in-progress (signed build and phone launch complete; live-domain verification pending)

## Requirement

Create a Google Bubblewrap Trusted Web Activity for https://flashfoods.in with package ID in.flashfoods.app and app label Flash Foods, preserve the existing website, publish Digital Asset Links configuration, and produce a locally signed testing APK and Play upload AAB with build/publishing instructions.

## Affected components

- `android/flashfoods-twa/` — Bubblewrap project, build script, instructions, and signed artifacts
- `server.js`, `routes/asset-links.js`, `public/.well-known/assetlinks.json` — serve Digital Asset Links
- `tests/unit/asset-links.test.js` — endpoint integration coverage
- root `README.md` and `.gitignore` — documentation and local signing/build exclusions

## Risks

- The live domain must serve the generated association file before Chrome can verify the TWA.
- Google Play App Signing requires adding its certificate fingerprint after Play enrollment.
- The local Android SDK's malformed package metadata prevented creating an AVD for runtime testing.

## Tasks

- [x] Confirm hosted HTTPS origin, app identity, branding, and upload-key approach with the user.
- [x] Generate the Bubblewrap TWA project and signed APK/AAB without replacing the website.
- [x] Add the narrowly scoped Digital Asset Links endpoint and focused integration test.
- [x] Document build, key custody, deployment, and Play publishing steps.
- [x] Verify signatures, JavaScript syntax, and the Digital Asset Links endpoint test.
- [x] Install and launch the APK on the user's Samsung SM-M515F phone.
- [ ] Deploy the website changes and verify the live Digital Asset Links association.

## Verification evidence

- `bubblewrap doctor` passed.
- `node --test tests/unit/asset-links.test.js`: 1/1 passed.
- `node --check` passed for `server.js`, `routes/asset-links.js`, and the focused test.
- APK signature verified with v2/v3; its SHA-256 matches the checked-in association.
- AAB JAR signature verified.
- APK installed and launched on the user's Samsung SM-M515F phone; trusted-origin status remains unverified because the live association file has not been deployed.
- Orchestrator smoke verification ran but reported whitespace because the pre-existing verification report has trailing spaces and Windows CRLF is flagged on changed Markdown/JavaScript lines. The implementation diff check passed with `cr-at-eol` enabled and the pre-existing report excluded.
- No AVD or connected device is configured. Hardware acceleration is available, but AVD creation failed because Android SDK package metadata is malformed.
- The live association URL still needs deployment; the existing endpoint returned 404 during initial inspection.
