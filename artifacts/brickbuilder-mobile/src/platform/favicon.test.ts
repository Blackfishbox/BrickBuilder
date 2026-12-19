import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("embeds the app logo in the favicon instead of requesting another file", () => {
  const favicon = readFileSync("public/favicon.svg", "utf8");
  const embeddedPng = favicon.match(/href="data:image\/png;base64,([^"]+)"/)?.[1];

  expect(embeddedPng).toBeDefined();
  expect(Buffer.from(embeddedPng!, "base64")).toEqual(
    readFileSync("public/icons/brickbuilder-192.png"),
  );
});

it("embeds the seasonal logo in a standalone favicon asset", () => {
  const favicon = readFileSync("public/icons/brickbuilder-seasonal.svg", "utf8");
  const embeddedPng = favicon.match(/href="data:image\/png;base64,([^"]+)"/)?.[1];

  expect(embeddedPng).toBeDefined();
  expect(Buffer.from(embeddedPng!, "base64")).toEqual(
    readFileSync("public/icons/brickbuilder-seasonal-192.png"),
  );
});
