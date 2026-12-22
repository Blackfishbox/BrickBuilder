import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";
import { getAppLogoUrl, isSeasonalLogoDate } from "./seasonal-branding";

it.each([
  [new Date(2026, 10, 30), false],
  [new Date(2026, 11, 1), true],
  [new Date(2026, 11, 30), true],
  [new Date(2026, 11, 31), false],
  [new Date(2027, 0, 1), false],
])("selects the seasonal logo correctly for %s", (date, expected) => {
  expect(isSeasonalLogoDate(date)).toBe(expected);
  expect(getAppLogoUrl(date)).toBe(
    `${import.meta.env.BASE_URL}${expected ? "favicon-seasonal.svg" : "favicon.svg"}`,
  );
  // Apache's default alias.conf hijacks /icons/; keep web/PWA logo URLs outside /icons/.
  expect(getAppLogoUrl(date)).not.toContain("/icons/");
});

it("switches between the original and seasonal Android launcher aliases", () => {
  const manifestText = readFileSync(new URL("../../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  const manifest = new XMLParser({ ignoreAttributes: false }).parse(manifestText).manifest;
  const aliases = manifest.application["activity-alias"] as Record<string, string>[];

  expect(aliases).toHaveLength(2);
  expect(aliases.find(alias => alias["@_android:name"] === ".DefaultMainActivity")).toMatchObject({
    "@_android:enabled": "true",
    "@_android:icon": "@mipmap/ic_launcher",
  });
  expect(aliases.find(alias => alias["@_android:name"] === ".SeasonalMainActivity")).toMatchObject({
    "@_android:enabled": "false",
    "@_android:icon": "@mipmap/ic_launcher_seasonal",
  });

  const receiver = manifest.application.receiver as Record<string, any>;
  expect(receiver["@_android:name"]).toBe(".SeasonalAppIconReceiver");
  const receiverActions = receiver["intent-filter"].action;
  const actions = Array.isArray(receiverActions) ? receiverActions : [receiverActions];
  expect(actions.map((action: Record<string, string>) => action["@_android:name"]))
    .toContain("android.intent.action.BOOT_COMPLETED");
});

it("keeps instruction PDF branding bound to the original app icon", () => {
  const footer = readFileSync(new URL("../features/instructions/pdf-footer.ts", import.meta.url), "utf8");
  expect(footer).toContain('public/icons/brickbuilder-192.png?inline');
  expect(footer).not.toContain("brickbuilder-seasonal");
});
