import { describe, expect, it, jest } from "@jest/globals";
import { DestroyedError, TokenizeError } from "./errors";
import { createRequestClient } from "./requestClient";

const setUp = () => {
  const port = { postMessage: jest.fn() };
  const client = createRequestClient(
    Promise.resolve(port as unknown as MessagePort)
  );
  return { port, client };
};

describe("createRequestClient", () => {
  it("sends the payload with the request and resolves with the matching response", async () => {
    // given
    const { port, client } = setUp();

    // when
    const pending = client.request("focus", { field: "cvc" });
    await Promise.resolve();
    client.settle({ type: "response", id: 1, result: "ok" });

    // then
    expect(port.postMessage).toHaveBeenCalledWith({
      field: "cvc",
      type: "focus",
      id: 1,
    });
    await expect(pending).resolves.toBe("ok");
  });

  it("rejects with the error codes of a failed request", async () => {
    // given
    const { client } = setUp();

    // when
    const pending = client.request("tokenize");
    await Promise.resolve();
    client.settle({
      type: "response",
      id: 1,
      error: "Validation failed",
      errors: { cvc: "REQUIRED" },
    });

    // then
    await expect(pending).rejects.toMatchObject({
      name: "TokenizeError",
      errors: { cvc: "REQUIRED" },
    });
    await pending.catch((error) => expect(error).toBeInstanceOf(TokenizeError));
  });

  it("rejects pending requests when closed", async () => {
    // given
    const { client } = setUp();
    const pending = client.request("tokenize");
    await Promise.resolve();

    // when
    client.close(new DestroyedError());

    // then
    await expect(pending).rejects.toBeInstanceOf(DestroyedError);
  });

  it("refuses requests made after it was closed", async () => {
    // given
    const { port, client } = setUp();
    client.close(new DestroyedError());

    // when
    const pending = client.request("tokenize");

    // then
    await expect(pending).rejects.toBeInstanceOf(DestroyedError);
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it("refuses a request that was waiting for the port when it was closed", async () => {
    // given
    let connect: (port: MessagePort) => void = () => {};
    const port = { postMessage: jest.fn() };
    const client = createRequestClient(
      new Promise((resolve) => (connect = resolve))
    );
    const pending = client.request("tokenize");

    // when
    client.close(new DestroyedError());
    connect(port as unknown as MessagePort);

    // then
    await expect(pending).rejects.toBeInstanceOf(DestroyedError);
    expect(port.postMessage).not.toHaveBeenCalled();
  });
});
