import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { createId } from "./id";

describe("createId", () => {
  const randomUUID = crypto.randomUUID;

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(crypto, "randomUUID", {
      value: randomUUID,
      configurable: true,
    });
  });

  it("uses randomUUID where it exists", () => {
    // given
    jest
      .spyOn(crypto, "randomUUID")
      .mockReturnValue("11111111-2222-3333-4444-555555555555");

    // when
    const id = createId();

    // then
    expect(id).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("falls back to random bytes in a context without randomUUID", () => {
    // given
    Object.defineProperty(crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });

    // when
    const first = createId();
    const second = createId();

    // then
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
  });
});
