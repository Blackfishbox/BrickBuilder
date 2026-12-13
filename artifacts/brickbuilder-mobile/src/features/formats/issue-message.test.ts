import { describe, expect, it } from "vitest";
import { translate } from "@/i18n/messages";
import { localizedImportFailureDetail } from "./issue-message";

const english = (id: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
  translate("en", id, values);

describe("localizedImportFailureDetail", () => {
  it("explains a non-LDraw response such as a hosting access page", () => {
    expect(localizedImportFailureDetail(
      ["39793.dat: Quellbytes: Prüfsumme fehlt oder stimmt nicht.. Nicht gerendert, Quelldaten erhalten."],
      english,
    )).toBe(translate("en", "import.issue.unexpectedResponse"));
  });

  it("keeps network failures distinguishable", () => {
    expect(localizedImportFailureDetail(["48989.dat: Failed to fetch. API-Ziel: x"], english))
      .toBe(translate("en", "import.issue.networkFailure"));
  });
});
