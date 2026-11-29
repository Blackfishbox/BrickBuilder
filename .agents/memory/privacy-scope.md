---
name: Privacy policy scope
description: Keep Android and PWA privacy notices separate and limit each to its own data flows.
---

The user originally specified “Nur lokal” and later explicitly requested Android
support for their own geometry API and corresponding privacy disclosures.
Keep model processing local, with remote geometry default-off and explicitly
enabled in the privacy dialog. The Android policy covers this optional service,
not arbitrary hosted PWA installations. Maintain separate Android and PWA
privacy notices: omit PWA details from Android's notice and Android-only details
from the PWA notice.

**Why:** The user approved optional first-party downloads, not model uploads,
tracking, or replacing offline operation with a server dependency. The user
also asked that each platform's privacy notice describe only that platform.

**How to apply:** Recheck native sharing, temporary exports and offline transport
when updating the policy. Do not claim Android is entirely network-free or
silently extend its policy to a hosted PWA. Conversely, do not include Android
billing, Premium, or opt-in requirements in the PWA notice. Actual hosting
provider/location and log retention must be verified with the operator, never
invented from the code. Keep controller contact details in the policy itself,
never in agent memory.

The user confirmed Ultahost, Frankfurt (Germany), and 30-day Apache access/error
log retention for their API hosting.

**Why:** These are operator-supplied facts, not values inferable from the code.

**How to apply:** Keep privacy disclosures consistent with those facts unless
the operator changes them. Editing the policy does not configure server-side
log deletion or establish the provider's subprocessor/transfer arrangements.

Write privacy notices consistently from the BrickBuilder perspective in German
and English, not in the first person or alternating with “the controller.”
Keep the named person's legal role explicit in the contact section.

**Why:** The user requested a uniform BrickBuilder perspective.

**How to apply:** Use BrickBuilder for statements about the service, support,
and processing. Retain legally necessary controller identification without
presenting the product name as a separate legal entity.
