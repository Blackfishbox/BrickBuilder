# Standalone Android and Google Play preparation

## System Back navigation

The Android system Back button/gesture dismisses the topmost help, menu, drawer
or dialog before leaving the instruction view or requesting app exit. Nested
dialogs retain their existing busy-state guards. In-progress instruction exports
and automatic step generation receive cancellation instead of terminating the app.

At the editor root, Back shows a native toast in the selected app language.
A second press within two seconds closes the activity. Dismissing a UI layer,
pausing the activity or letting the window expire resets this exit sequence.
Browser history and PWA navigation are unchanged.

Regression checks cover actual help dismissal, editor menu/drawer state,
nested modal guards and the native exit-window state machine:

```sh
python3 -m unittest scripts/android/test_back_navigation.py
pnpm --filter @workspace/brickbuilder exec vitest run src/platform/android-back.test.tsx src/App.dialog-readability.test.tsx src/features/instructions/preview.test.tsx
```

These checks do not replace device verification of both gesture Back and
three-button navigation, including the toast and activity exit.

## Background instruction PDF exports

Both instruction PDF exports use the app-local `PdfExport` Capacitor plugin and
a user-started, non-exported `dataSync` foreground service. The service shows
progress and a cancel action, holds a bounded partial CPU wake lock (not a screen
wake lock), and keeps the WebView's JavaScript timers and renderer eligible to
run while the activity is paused. It stops after success, cancellation, errors,
activity destruction, task removal, or a one-hour timeout. It is not restarted
after process death and never starts at boot.

Android 13+ may request notification permission on the first export. Declining
does not prevent the service from running, but Android may show it only in the
active-apps/task-manager UI. File creation and writing finish before the service
releases its wake lock. Sharing waits until the activity resumes; a retry reuses
the prepared local PDF rather than rebuilding it.

**Play Console:** declare the `FOREGROUND_SERVICE_DATA_SYNC` use case as
user-initiated file export/local file processing in the foreground-service
permissions declaration, including any demonstration evidence requested by
Google. These are local operations: no model is uploaded for background export.
The manifest also declares `FOREGROUND_SERVICE`, `WAKE_LOCK` and
`POST_NOTIFICATIONS`. No battery-optimization exemption is requested.

This is best-effort background execution, not a persistent native rendering job.
Force-stop, process/renderer death, OEM battery restrictions, or Android's
foreground-service quota can interrupt an export. Graphics-context loss fails
explicitly instead of sharing blank or stale PDF images. Browser/PWA exports do
not use this Android service and cannot promise screen-off execution.

Device verification for **both** PDF variants: export a multi-page model, switch
to another app, turn the screen off, return, and inspect the finished PDF.
Check notification cancellation, denied notification permission, and repeated
exports; the foreground notification and wake lock must not remain after the
job ends. Automated web tests do not establish this native-device behavior.

The GitHub **`main` branch is the only Android release source**. Every push to
`main` starts the Google Play workflow, unless its latest commit is marked
`No-Android-Release: true`; after the required checks, it builds a
signed AAB and waits at the GitHub **`production` environment**. Its required
reviewers must approve before the workflow uploads that AAB directly to the
production track. The workflow does not publish to the closed `alpha` track.
Manual runs from `main` use the same production approval gate and can override
the version name and localized release notes.

## What runs locally

Capacitor 9 packages the Vite output into an Android WebView. Its secure
`https://localhost` origin is an **in-process asset handler**, not a hosted
web server or a connection to the developer's computer. JavaScript, Three.js,
workers, original bundled LDraw resources, connector metadata and the reviewed
catalog snapshot are installed with the app. IndexedDB remains local to the
Android application.

There is no `server.url`, live-reload host, analytics SDK, account, advertising
SDK or Play upload client in the native application. The manifest requests
Internet access for Google Play Billing/RevenueCat and the optional geometry
download, but no broad storage permission. The PWA service worker is
disabled for the native build; Android updates replace its packaged assets.
The web/PWA keeps its normal behavior and precaches the same shared part
packages.

Each release run retains the signed AAB and matching ProGuard/R8 `mapping.txt`
as downloadable GitHub artifacts. After the production upload succeeds, it
also keeps a same-run payload with those files and the generated German and
English notes for 14 days. The workflow does not change store listing text or
graphics; those are managed separately in Play Console.
The one-time emulator screen-measurement and screenshot workflow has been
removed; signing, privacy and ordinary regression checks remain.

Native status/navigation bar, display-cutout and keyboard bounds are handled
by the activity's content container, verified by one-time emulator checks. See
[Native Android system-bar bounds](android-system-insets.md).

### Important coverage limits

- The complete **mapping/search catalog is not the complete geometry library**.
  The two original packages, six pinned default packages and four additive
  LDraw 2026-11 packages provide
  383 selectable references (382 physical parts and one compatibility alias).
  See [default offline parts](default-offline-parts.md) for exact coverage,
  licenses, storage increase and verification.
  The existing import-geometry snapshot and geometries already present in a
  project/local database remain available.
- Importing LDR/MPD/IO does not magically supply every missing geometry. The
  native build calls the hosted geometry resolver only with
  [Premium](android-premium.md) **and** the separate privacy opt-in, and never
  silently fetches a newer upstream dataset. Missing parts retain the existing part-ID warnings.
  A complete, independently installable offline geometry distribution is a
  separate release prerequisite if the store listing promises that coverage.
- Native and browser IndexedDB are separate. Export projects from the PWA as
  internal JSON and import them into Android; do not clear the browser first.
- Local model import continues through the system file chooser. Model export
  and the inventory template use Android's local share/save sheet, not browser
  `blob:` downloads. Instruction PDFs open the system **Save as** dialog. Choose Files/a document provider there and verify the saved
  file. A cancelled share is not evidence that a backup exists.
- The app does not send models to a server. Online geometry requests contain only
  the needed LDraw file paths; see [privacy policies](privacy-policy.md).
  A share target selected by the user can itself be a cloud application.
- A browser/Node test is **not an Android hardware, WebGL, file-provider, memory
  or performance test**. These checks must happen before production submission.

## Identity, tools and versions

- Release application ID: `brickbuilder.blackfishbox.de`.
  Create or select a Play Console listing for this exact ID before the first
  upload; the ID cannot be changed for that listing.
- The former ID, `io.github.blackfishbox.brickbuilder`, is a different app.
  An existing listing under that ID cannot be converted. Publishing with the
  new ID creates a separate app; existing installs and their data do not
  migrate automatically.
- Debug ID: `brickbuilder.blackfishbox.de.debug`; separate projects and
  storage, allowing debug and release apps to coexist.
- Minimum Android: API 26 (Android 8). Target/compile: API 37.
  Actual 3D functionality also requires a working current Android System WebView
  and suitable WebGL/GPU support; the minSdk is not a performance guarantee.
- Node 24, pnpm 12.31.0, JDK 21, Android SDK platform 37.0 and build tools
  37.0.0. Use an Android Studio version that supports Android Gradle Plugin 9.5.
- The checked-in Gradle wrapper uses Gradle 9.9.4 and Android Gradle Plugin 9.5.3.
- No NDK or bundled native `.so` library is introduced by this wrapper and its
  current Java plugins. Recheck 64-bit/16-KB requirements when adding plugins.

Google's policy checked on 2026-11-01 requires API 36 for new submissions
starting 2026-08-31. Recheck the official policy immediately before submission.

## Obtain the reviewed offline catalog

The hash and byte count are pinned in
`artifacts/brickbuilder/src/features/catalog/manifest.json`:

```text
SHA-256 292a3881646da6ce0d715dd70ba6c37be93ef7663ba1e77796b2d6ccd31f506c
Bytes   2180813
```

The reviewed, licensed snapshot is versioned under
`artifacts/brickbuilder/snapshots/catalog-<SHA-256>.bin`. Prepare the
build input without downloading from a server:

```sh
node scripts/android/prepare-catalog.mjs
sha256sum generated-artifacts/android-inputs/catalog.bin
```

That source is needed **only at build time**, never on the Android device.
The preparation verifies both length and SHA-256 before copying the exact bytes
into the Android asset tree at the manifest's relative `.bin` path. Do not remove
the filename extension: Capacitor's HTML5 router serves `index.html` for an
extensionless URL, even when a matching catalog asset exists in the AAB.

GitHub builds run the same preparation command and validate the pinned byte
count and SHA-256 before testing. They no longer require `ANDROID_CATALOG_URL`
or a working hosted catalog route. Retain the Rebrickable attribution/terms in
the manifest. Never substitute a user model or an automatically refreshed
external catalog. Raw upstream downloads and generated build inputs remain
outside Git.

## Local build

From the repository root, with the Android SDK/JDK available:

```sh
pnpm install --frozen-lockfile
export ANDROID_CATALOG_PATH="$PWD/generated-artifacts/android-inputs/catalog.bin"
pnpm --filter @workspace/brickbuilder android:prepare
cd artifacts/brickbuilder/android
bash gradlew assembleDebug bundleRelease lintRelease
```

On Windows, set the same environment variables in PowerShell and use
`gradlew.bat`. `android:prepare` itself sets the Vite/native environment
cross-platform. Android Studio can manage your local SDK via
`android/local.properties`; never commit that file.

Outputs:

- `app/build/outputs/apk/debug/app-debug.apk`: installable test build.
- `app/build/outputs/bundle/release/app-release.aab`: **unsigned** without upload
  key configuration. It is not accepted by Google Play in this state.

An AAB is not directly installable like an APK. Use the APK for sideload testing
or Play's internal testing to exercise a signed AAB.

## GitHub Actions

Workflow: `.github/workflows/android-google-play.yml`.
Every push to `main` starts the signed build and a production upload that waits
for approval in the `production` environment. A push whose latest commit message
contains the line `No-Android-Release: true` skips both jobs; use it for changes
that do not affect the app, such as documentation. To start a manual run with
optional version or release-note overrides, use
**Actions → Build Android App and Deploy to Google Play Store → Run workflow** and select
`main`. A run selected on another branch fails its explicit branch guard and
cannot publish.

### One-time configuration

1. In Google Cloud, enable the **Google Play Android Developer API** for the
   project containing your service account.
2. In Play Console, invite the service account's email under **Users and
   permissions**. Grant access to `brickbuilder.blackfishbox.de`, permission to
   view app information, **Release to production, excluding devices, and use
   Play App Signing**.
3. The app listing must already exist. If no binary has ever been uploaded,
   perform the first signed AAB upload manually in Play Console; the API cannot
   create the initial app listing. Complete required declarations, Play App
   Signing and any first-release setup before expecting workflow publication.
4. In GitHub **Settings → Secrets and variables → Actions**, add the repository
   secret **`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`**. Paste the complete original
   service-account JSON, including its private key, directly into GitHub's
   secret editor. Do not base64-encode it and do not commit/upload the JSON as
   a source file, chat attachment or build artifact.
   Direct link:
   https://github.com/Blackfishbox/BrickBuilder/settings/secrets/actions/new
5. Keep the existing repository signing and privacy secrets configured:
   - `ANDROID_UPLOAD_KEY_BASE64`
   - `ANDROID_UPLOAD_STORE_PASSWORD`
   - `ANDROID_UPLOAD_KEY_ALIAS`
   - `ANDROID_UPLOAD_KEY_PASSWORD`
   - `PRIVACY_CONTROLLER_NAME`
   - `PRIVACY_CONTROLLER_STREET`
   - `PRIVACY_CONTROLLER_POSTAL_CITY`
   - `PRIVACY_CONTROLLER_COUNTRY`
   - `PRIVACY_CONTROLLER_CO` (optional address line)

   Also add **`NVD_API_KEY`**, a free key from the
   [National Vulnerability Database](https://nvd.nist.gov/developers/request-an-api-key).
   The required OWASP dependency scan fails without it.
6. Optionally set `ANDROID_VERSION_CODE_OFFSET` (default `0`). The displayed
   version name is generated as `1.0.<versionCode>`; no separate version-name
   repository variable is needed.

### What each run does

1. A run from `main` checks all npm dependencies with
   `pnpm run audit:dependencies` (any reported advisory blocks the release), runs
   the complete app test suite in four parallel jobs and the WebGL tests in the
   runner's Chrome, builds the signed release
   AAB, checks its signature/privacy policy and generates R8 mapping. The
   required OWASP scan retries temporary NVD HTTP 429/5xx responses up to three
   times; findings and persistent scan failures still block release. The
   production job starts only if the build and all test jobs succeed. Missing or
   malformed publishing secrets fail early with a clear error.
2. The AAB and matching `mapping.txt` remain available in the run's **Artifacts**
   for 14 days, even if the later Play upload fails, together with the Android
   dependency security reports. No emulator screenshots
   or measurement reports are produced.
3. The `production` job targets GitHub Environment **`production`**. GitHub
   holds the job before any publishing steps until the environment's required
   reviewers approve.
4. After approval, the job downloads this run's exact AAB and R8 mapping,
   generates German (`de-DE`) and English (`en-US`) release notes (each limited
   to 500 characters), and uploads them directly to the **`production`** track
   with release status **`completed`** and `changesNotSentForReview: false`.
   It preserves the signed bundle, mapping and notes as audit artifacts after a
   successful upload. Failed builds or an unapproved production job do not
   publish anything. The workflow does not modify store listing text or
   graphics, including a manually maintained English (`en-US`) listing.

Configure the GitHub environment at **Settings → Environments → production**,
and set the required reviewers there. Keep the `production` job attached to
that environment; GitHub enforces its approval gate before the job can upload
to Google Play.

The notes are precise, hand-written German and English commit trailers, not an AI
translation or a claim that every changed area contains a verified bug fix.
They require no paid API. Include both `Release-Notes-DE` and
`Release-Notes-EN` trailers for app changes intended for release; complete-batch
trailers can cover older commits during a localization rollout. Manual runs can
override the generated notes with `release_notes_de` and/or `release_notes_en`;
the optional `version_name` input overrides the generated `1.0.<versionCode>`
displayed version. The GitHub Actions step summary shows both localized notes.

### Changelog in the app

The main menu ends with a changelog of all production releases. The notes of
earlier releases are kept in
`artifacts/brickbuilder/src/features/changelog/changelog.json`, exactly as they
were published. Before each build, `scripts/android/changelog.mjs` asks GitHub
for production releases that are newer than this file, reads their notes from the
commit trailers and writes them, together with the release being built, to
`changelog.generated.json` next to it. That file is not committed, so no
workflow needs write access to the repository. `deploy.sh` does the same for the
web app, without an entry for unpublished changes; if GitHub cannot be reached,
it keeps the entries it already has. The app shows one entry per day: the
highest version of that day with the changes of all its versions.

If an earlier release is still waiting for approval while the next one is built,
the next one lists the changes of both. Notes and version names entered for a
manual run are only contained in that run's own build. To keep them, and at
least once a year because GitHub removes old workflow runs, write the later
releases into the committed file, correct them if needed, and commit it:

```sh
GH_TOKEN=… node scripts/android/changelog.mjs --update-committed
```

`completed` submits the production release for Google Play review after the
GitHub environment approval. Google review, managed publishing, incomplete
declarations or account restrictions can delay/prevent availability;
the workflow cannot bypass them. It does not change the tester list.
If Google rejects the submission, the job fails explicitly; it does not silently
retry as a draft or leave the changes unsubmitted for review.

Production uploads are serialized to avoid conflicting Play edits; active
uploads are never cancelled. Under GitHub concurrency rules, a newer waiting
production job can replace an older waiting one. Each run has its own independent
build and downloadable artifacts. An older run is refused if a newer release
has already succeeded. Avoid editing the same release manually in Play Console
while an upload is running.

The version code is `ANDROID_VERSION_CODE_OFFSET + GITHUB_RUN_NUMBER`.
Unless manually overridden, the displayed Android version and Play release name
are `1.0.<versionCode>` (for example, version code `372` becomes `1.0.372`).
**Every Play upload must have a strictly higher code than previous uploads**,
including manual uploads. Adjust the offset before the next release if
necessary. If Google Play was temporarily unavailable, **Re-run failed jobs**
repeats only the upload with the already built AAB and asks for approval again.
Re-running a run that already uploaded its AAB does not create a new
code; push a new commit to `main` or start a manual run instead.

The workflow verifies signatures and uses the existing permanent upload key,
never a debug key or a newly generated replacement. Private controller details
are injected at build time as before, not committed to the repository.

GitHub-hosted runner minutes/storage are subject to your GitHub account's
allowance and spending settings. No paid service is configured or purchased.

## Upload key and Play App Signing

Create an upload key locally using Android Studio's **Generate Signed Bundle**
flow or `keytool`, protect it with a strong password, and maintain a secure
offline backup. Store key material only in your own secure storage and GitHub
Actions secrets, never in source, chat, an artifact or a public issue.
Enable **Play App Signing** in the Play Console. The upload key and Play's app
signing key have different roles; do not substitute the debug key.

For local signed builds, set these environment variables without putting their
values in project files:

```text
ANDROID_UPLOAD_STORE_FILE       absolute path to your upload keystore
ANDROID_UPLOAD_STORE_PASSWORD   keystore password
ANDROID_UPLOAD_KEY_ALIAS        upload key alias
ANDROID_UPLOAD_KEY_PASSWORD     key password
ANDROID_REQUIRE_SIGNING         true
BRICKBUILDER_VERSION_CODE       a new positive increasing number
BRICKBUILDER_VERSION_NAME       e.g. 1.0.372
```

Then run `bash gradlew assembleRelease bundleRelease lintRelease`.

## Play Console checklist — not completed by generating a bundle

- Register/verify the correct developer account. Google may charge a developer
  registration fee; no account or purchase is created by this preparation.
- Confirm application ID, publisher name, support contact and countries.
- Review the offline coverage above and use truthful listing text. The app is
  independent of LEGO, BrickLink, Studio, Rebrickable and LDraw; do not imply
  endorsement or use protected logos as your branding.
- Prepare a 512×512 store icon, 1024×500 feature graphic and genuine Android
  screenshots. Existing browser previews are not native-device screenshots.
  The Android launcher uses PNG icons generated from the BrickBuilder logo in
  `artifacts/brickbuilder/public/icons/`, including date-switched seasonal variants.
- Keep the public HTTPS privacy policy current. It is rendered from
  `scripts/android/privacy.html` and published with the landing page; see
  [privacy policies](privacy-policy.md). Complete Data safety, ads declaration, content rating, target audience
  and app access declarations based on the actual final binary and SDKs.
- Check per-file LDraw attribution/CC BY and CC0, LDCad shadow CC BY-SA metadata
  obligations and Rebrickable terms for distribution. Keep app code and data
  licensing separate; do not claim the entire payload has one MIT license.
- Use internal testing first. New personal accounts can have mandatory closed
  testing/device verification before production access; follow the current
  requirements shown for your account.
- Test offline immediately after a fresh installation, import/export/save,
  sharing cancellation and low storage, background/kill/restart recovery,
  orientation and system bars, touch gestures, standard snapping, large models
  and devices/WebViews at your declared minimum and current Android.
- Upload the verified **signed AAB**, inspect Play's warnings/pre-launch report,
  and request review only after the above checks. There is no approval guarantee.

## Verification limits

The native web payload build, embedded catalog checksum, Capacitor plugin sync,
TypeScript and local export/transport tests can be verified in this workspace.
A native Gradle APK/AAB build requires an Android SDK/JDK or a configured Actions
runner. A generated Gradle project alone is not proof of an installable APK.

Signed native builds and Play submissions run through the workflow above.
Real-device testing, store graphics and the Play Console declarations remain
manual tasks for each release. A complete offline geometry expansion is not silently
included or promised by this preparation.

## Official references

- https://capacitorjs.com/docs/getting-started/environment-setup
- https://capacitorjs.com/docs/android
- https://developer.android.com/studio/publish/app-signing
- https://developer.android.com/guide/app-bundle
- https://support.google.com/googleplay/android-developer/answer/11926878
- https://support.google.com/googleplay/android-developer/answer/14151465
- https://support.google.com/googleplay/android-developer/answer/10787469
