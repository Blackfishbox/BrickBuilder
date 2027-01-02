# Localized Google Play release notes

Every Android app change included in a release from `main` should include one
user-facing note in German and one in English:

```text
Describe a visible user change

Release-Notes-DE: Eine konkrete, kurze Beschreibung der Änderung.
Release-Notes-EN: A concise, concrete description of the same change.
```

The release workflow starts on every push to `main` and, after approval, publishes
these as `de-DE` and `en-US`. Each locale has Google's 500-character limit. Notes must describe what users can actually do or notice;
do not infer a feature from filenames or use generic summaries such as
“updated instructions.” They are for Android only: never mention the PC, the browser or
the PWA, and leave out changes that only show there.

For changes that should not produce an Android release, such as documentation, end
the commit message with this line and omit the release-note trailers:

```text
No-Android-Release: true
```

The workflow checks only the latest commit of a push. The next release after such a
commit must use the complete-summary trailers described below, because the skipped
commit has no notes of its own.

For a release batch that contains older commits without both translations, the
latest commit may provide one complete summary for the affected locale:

```text
Release-Notes-DE-Complete: Vollständige kurze Zusammenfassung auf Deutsch.
Release-Notes-EN-Complete: A complete concise summary in English.
```

A complete note replaces earlier per-commit aggregation for its language. If a
later failed release attempt also has a complete note, the newest one takes
precedence; ordinary notes on commits after it are appended. Each commit may
contain at most one complete note per language. A manual workflow run can instead
provide separate German and English notes.

After an authorized history rewrite, a previous successful release's commit SHA
may no longer exist in the branch. In that case, the latest commit must include
one complete note for each locale; the workflow uses those notes as the new
baseline and fails clearly if either is missing.
