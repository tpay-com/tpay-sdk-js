import { describe, expect, it } from "@jest/globals";
import { TPAY_URLS } from "./config";

describe("TPAY_URLS", () => {
  it.each(Object.entries(TPAY_URLS))(
    "has an https base ending with a slash for %s",
    (_stage, raw) => {
      // when
      const url = new URL(raw);

      // then
      expect(url.protocol).toBe("https:");
      expect(url.pathname.endsWith("/")).toBe(true);
    }
  );

  it("cannot be changed at runtime", () => {
    // then
    expect(Object.isFrozen(TPAY_URLS)).toBe(true);
  });
});
