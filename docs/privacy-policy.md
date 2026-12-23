# App privacy policies and optional geometry downloads

The in-app policy at `artifacts/brickbuilder/public/privacy.html` covers only the
BrickBuilder PWA in which it is displayed. It is accessible from the project
menu, bundled for offline access, and contains no remote fonts or external
images. The Android release embeds a separately rendered Android-only policy
from `scripts/android/privacy.html`; keep Android disclosures out of the PWA
policy and do not replace the Android release template with the PWA copy.

`deploy.sh` fills the existing PWA privacy page's controller placeholders from
the server-only `/etc/brickbuilder/privacy.json`. The hosted landing page's
`privacy.html` is generated from the Android-only template, and
`impressum.html` is rendered from the same config. Neither legal page commits
those personal details to the repository. The deploy no longer depends on a
separate `/usr/local/sbin/brickbuilder-update-privacy.py` installation.

Before store publication:

1. Have the text legally reviewed and verify the actual release still matches
   its statements, especially native geometry transport, sharing, local storage
   and the absence of analytics/advertising SDKs.
2. After deploying the landing page, use
   `https://blackfishbox.de/brickbuilder/privacy.html` as the public Android
   policy URL. It must not require login, geofencing, a PDF download, or an
   editable-document link. The deploy script does not submit or update Play
   Console settings.
3. Enter that URL in Play Console. Complete the Data safety form based on the
   actual release and Google's definitions; a policy alone does not complete it.
4. Separately assess the public website's hosting, access logs, and other data
   processing; the in-app policy does not replace a website privacy notice.
5. If optional services, SDKs, cloud sync or network downloads are introduced,
   review the policy and store disclosures before release.

## Android optional geometry API

Geometry downloads are off by default. The Android privacy dialog records a
device-local opt-in; withdrawal stops subsequent requests, not packets already
sent. Missing geometry and dependency/legal file paths are requested from
`https://brickbuilder.blackfishbox.de/api/ldraw/file`. No project upload, local
filename, quantity, color or model name is sent. Requested parts could, with
considerable effort that I as server operator do not undertake and substantial
uncertainty, potentially allow inferences about a model. Downloaded geometry stays in the existing verified local
cache; bundled geometry and offline editing remain available without consent.

The operator confirmed that the API is hosted by **Ultahost in Frankfurt am
Main, Germany**, and that Apache access/error logs are retained for **30 days**.
The public policy reflects those supplied operational facts. This repository
change does not configure deletion or rotation on the Ubuntu server: ensure the
actual retention, including rotated logs and relevant backups, matches the
published period. Do not equate 30 rotated files with a 30-day retention policy
without checking the rotation schedule and the age of entries.

Before publication, verify the actual processor agreement, subprocessors and any
international access/transfer safeguards required by the hosting arrangement.
A German server location alone does not prove that all provider processing
occurs exclusively in Germany. Update Play Data safety for the actual
network-enabled release, including IP addresses/technical data.

Replace the HTML served at the existing `/brickbuilder-datenschutz` URL with
`artifacts/brickbuilder/public/privacy.html`; updating a Git branch does
not update the copy already installed on the Ubuntu server. The repository
template contains placeholders for the controller's name and postal address.
Preserve the completed values when updating the hosted copy; for a URL-only
change, edit the existing published page instead of copying the raw template.

User-selected cloud document providers and share targets can transfer exported
files independently. The native exporter leaves files in the app cache until
Android/the user clears them; the policy deliberately does not promise immediate
deletion or additional file encryption.

Official reference:
https://support.google.com/googleplay/android-developer/answer/10144311
