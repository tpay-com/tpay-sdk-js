import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CONNECT_TIMEOUT_MS } from "../config";
import { ConnectionError, DestroyedError } from "./errors";
import { SecureFields } from "./secureFields";

type Message = { type: string; id: number; field?: string };

type FakeIframe = {
  style: Record<string, string>;
  parentElement: unknown;
  isConnected: boolean;
  focus: jest.Mock;
  remove: jest.Mock;
};

const mockState = {
  iframes: [] as FakeIframe[],
  connects: 0,
  urls: [] as string[],
  sent: [] as Message[],
  reply: (_message: Message): Record<string, unknown> | null => ({}),
  onMessage: (_data: unknown) => {},
  destroyConnection: jest.fn(),
  portReady: Promise.resolve() as Promise<void>,
};

jest.mock("../config", () => ({
  ...jest.requireActual<typeof import("../config")>("../config"),
  TPAY_URLS: {
    production: "https://production.test/v1/",
    sandbox: "https://sandbox.test/v1/",
  },
}));

jest.mock("./orchestratorConnection", () => ({
  connectOrchestrator: ({
    url,
    onMessage,
  }: {
    url: URL;
    onMessage: (data: unknown) => void;
  }) => {
    mockState.connects += 1;
    mockState.urls.push(url.toString());
    mockState.onMessage = onMessage;
    const port = {
      postMessage: (message: Message) => {
        mockState.sent.push(message);
        const outcome = mockState.reply(message);
        if (outcome) {
          queueMicrotask(() =>
            onMessage({ type: "response", id: message.id, ...outcome })
          );
        }
      },
    };
    return {
      port: mockState.portReady.then(() => port),
      destroy: mockState.destroyConnection,
    };
  },
}));

jest.mock("../utils/iframe", () => ({
  createIframe: (url: URL) => {
    mockState.urls.push(url.toString());
    const iframe: FakeIframe = {
      style: {},
      parentElement: null,
      isConnected: false,
      focus: jest.fn(),
      remove: jest.fn(() => {
        iframe.parentElement = null;
        iframe.isConnected = false;
      }),
    };
    mockState.iframes.push(iframe);
    return iframe;
  },
}));

const CARD = { card: "enc", brand: "visa", last4: "1111" };

const container = () => {
  const classes = new Set<string>();
  const box = {
    classes,
    classList: {
      add: (...names: string[]) => names.forEach((name) => classes.add(name)),
      remove: (...names: string[]) =>
        names.forEach((name) => classes.delete(name)),
      toggle: (name: string, force: boolean) =>
        force ? classes.add(name) : classes.delete(name),
    },
    appendChild: jest.fn((child: FakeIframe) => {
      child.parentElement = box;
      child.isConnected = true;
    }),
  };
  return box as unknown as Element & {
    appendChild: jest.Mock;
    classes: Set<string>;
  };
};

const FIELDS = ["number", "expiry", "cvc"] as const;

const state = (overrides: Record<string, unknown> = {}) => ({
  type: "state",
  field: "number",
  empty: false,
  valid: false,
  complete: false,
  focused: false,
  errorCode: null,
  showError: false,
  ...overrides,
});

const mountAll = (sf: SecureFields) =>
  FIELDS.forEach((field) => sf.generateField(field).mount(container()));

describe("SecureFields", () => {
  beforeEach(() => {
    mockState.iframes = [];
    mockState.connects = 0;
    mockState.urls = [];
    mockState.sent = [];
    mockState.reply = () => ({ result: CARD });
    mockState.portReady = Promise.resolve();
    mockState.destroyConnection.mockClear();
  });

  describe("tokenize", () => {
    it("resolves with the card, brand and last four digits", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const result = await sf.tokenize();

      // then
      expect(result).toEqual(CARD);
    });

    it("rejects with the error codes per field", async () => {
      // given
      mockState.reply = () => ({
        error: "Validation failed",
        errors: { cvc: "REQUIRED" },
      });
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const result = sf.tokenize();

      // then
      await expect(result).rejects.toMatchObject({
        errors: { cvc: "REQUIRED" },
      });
    });

    it("rejects an answer that is not a card", async () => {
      // given
      mockState.reply = () => ({ result: "token" });
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const result = sf.tokenize();

      // then
      await expect(result).rejects.toThrow("returned no card");
    });

    it("shares the request of a call made while another is in flight", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const first = sf.tokenize();
      const second = sf.tokenize();
      await Promise.all([first, second]);

      // then
      expect(second).toBe(first);
      expect(mockState.sent.filter((m) => m.type === "tokenize")).toHaveLength(
        1
      );
    });

    it("sends a new request on retry after the previous one settled", async () => {
      // given
      mockState.reply = () => ({ error: "declined" });
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      await sf.tokenize().catch(() => {});
      mockState.reply = () => ({ result: CARD });

      // when
      const retry = await sf.tokenize();

      // then
      expect(retry).toEqual(CARD);
      expect(mockState.sent.filter((m) => m.type === "tokenize")).toHaveLength(
        2
      );
    });

    it("waits for the orchestrator when called before it is ready", async () => {
      // given
      let ready: () => void = () => {};
      mockState.portReady = new Promise<void>((resolve) => (ready = resolve));
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const result = sf.tokenize();
      await Promise.resolve();
      const sentBeforeReady = mockState.sent.length;
      ready();

      // then
      expect(sentBeforeReady).toBe(0);
      await expect(result).resolves.toEqual(CARD);
    });

    it("does not clear the fields", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      await sf.tokenize();

      // then
      expect(mockState.sent.map((m) => m.type)).toEqual(["tokenize"]);
    });
  });

  describe("ready", () => {
    const fieldsReady = (fields: string[]) =>
      mockState.onMessage({ type: "fields", fields });

    const settled = async (promise: Promise<void>) => {
      let state = "pending";
      promise.then(
        () => (state = "resolved"),
        () => (state = "rejected")
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      return state;
    };

    it("waits until the orchestrator reports every generated field", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      const ready = sf.ready();
      await settled(ready);
      fieldsReady(["number", "expiry"]);

      // when
      const before = await settled(ready);
      fieldsReady(["number", "expiry", "cvc"]);

      // then
      expect(before).toBe("pending");
      expect(await settled(ready)).toBe("resolved");
    });

    it("resolves at once when the fields were reported before it was called", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      fieldsReady(["number", "expiry", "cvc"]);

      // when
      const ready = sf.ready();

      // then
      expect(await settled(ready)).toBe("resolved");
    });

    it("waits again for a field that dropped out", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      fieldsReady(["number", "expiry", "cvc"]);
      fieldsReady(["number", "expiry"]);

      // when
      const ready = sf.ready();

      // then
      expect(await settled(ready)).toBe("pending");
    });

    it("ignores field names it does not know", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("cvc").mount(container());
      fieldsReady(["password"]);

      // when
      const ready = sf.ready();

      // then
      expect(await settled(ready)).toBe("pending");
    });

    it("rejects with a ConnectionError when a field does not show up in time", async () => {
      // given
      jest.useFakeTimers();
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      const result = sf.ready();
      const rejected = expect(result).rejects.toBeInstanceOf(ConnectionError);
      await jest.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);

      // then
      await rejected;
      jest.useRealTimers();
    });

    it("rejects when the orchestrator cannot be reached", async () => {
      // given
      mockState.portReady = Promise.reject(new Error("no answer"));
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const result = sf.ready();

      // then
      await expect(result).rejects.toThrow("no answer");
    });

    it("rejects a call that was waiting when it is destroyed", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      const result = sf.ready();
      await settled(result);

      // when
      sf.destroy();

      // then
      await expect(result).rejects.toBeInstanceOf(DestroyedError);
    });

    it("rejects after it was destroyed", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.destroy();

      // when
      const result = sf.ready();

      // then
      await expect(result).rejects.toBeInstanceOf(DestroyedError);
    });
  });

  describe("showing fields", () => {
    const visibility = (index: number) =>
      mockState.iframes[index]!.style.visibility;

    it("keeps a field hidden until the orchestrator reports it", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);

      // when
      const before = [0, 1, 2].map(visibility);
      mockState.onMessage({ type: "fields", fields: ["number", "cvc"] });

      // then
      expect(before).toEqual(["hidden", "hidden", "hidden"]);
      expect([0, 1, 2].map(visibility)).toEqual([
        "visible",
        "hidden",
        "visible",
      ]);
    });

    it("hides a field again when it drops out", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      mockState.onMessage({ type: "fields", fields: ["number"] });

      // when
      mockState.onMessage({ type: "fields", fields: [] });

      // then
      expect(visibility(0)).toBe("hidden");
    });
  });

  describe("stage", () => {
    const hostOf = (index: number) => {
      const url = new URL(mockState.urls[index] ?? "");
      return url.origin + url.pathname;
    };

    it("loads the orchestrator and fields from production by default", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      sf.generateField("number");

      // then
      expect(hostOf(0)).toBe("https://production.test/v1/orchestrator");
      expect(hostOf(1)).toBe("https://production.test/v1/fields/number");
    });

    it("loads them from the sandbox when asked to", () => {
      // given
      const sf = new SecureFields({ publicKey: "key", stage: "sandbox" });

      // when
      sf.generateField("number");

      // then
      expect(hostOf(0)).toBe("https://sandbox.test/v1/orchestrator");
      expect(hostOf(1)).toBe("https://sandbox.test/v1/fields/number");
    });

    it.each(["staging", "toString", "__proto__", "", 1, null])(
      "refuses an unknown stage: %p",
      (stage) => {
        // when / then
        expect(
          () => new SecureFields({ publicKey: "key", stage: stage as never })
        ).toThrow("Unknown Secure Fields stage");
      }
    );
  });

  describe("clientKey", () => {
    it("is the public key, added to the orchestrator and the fields", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      sf.generateField("number");

      // then
      const urls = mockState.urls.map((url) => new URL(url));
      expect(urls).toHaveLength(2);
      urls.forEach((url) =>
        expect(url.searchParams.get("clientKey")).toBe("key")
      );
    });
  });

  describe("connecting", () => {
    it("does not open the orchestrator until something needs it", () => {
      // when
      new SecureFields({ publicKey: "key" });

      // then
      expect(mockState.connects).toBe(0);
    });

    it("opens the orchestrator once, with the first field", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      sf.generateField("number");
      sf.generateField("cvc");

      // then
      expect(mockState.connects).toBe(1);
    });

    it("does not open an orchestrator when destroyed before use", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      sf.destroy();

      // then
      expect(mockState.connects).toBe(0);
      expect(mockState.destroyConnection).not.toHaveBeenCalled();
    });
  });

  describe("generateField and mounting", () => {
    it("returns the same field and one iframe when generated twice", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      const first = sf.generateField("number");
      const second = sf.generateField("number");

      // then
      expect(second).toBe(first);
      expect(mockState.iframes).toHaveLength(1);
    });

    it("does not append the iframe again to the container it is in", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      const field = sf.generateField("number");
      const box = container();
      field.mount(box);

      // when
      field.mount(box);

      // then
      expect(box.appendChild).toHaveBeenCalledTimes(1);
    });
  });

  describe("field state classes", () => {
    const mountNumber = (
      props: Partial<{ validationMode: "live" | "tokenize" }> = {}
    ) => {
      const sf = new SecureFields({ publicKey: "key", ...props });
      const box = container();
      sf.generateField("number").mount(box);
      return { sf, box };
    };

    it("marks a mounted field as an empty tpay-field", () => {
      // when
      const { box } = mountNumber();

      // then
      expect([...box.classes].sort()).toEqual([
        "tpay-field",
        "tpay-field--empty",
      ]);
    });

    it("applies the state received before the field was mounted", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      const field = sf.generateField("number");
      mockState.onMessage(state({ focused: true, complete: true }));

      // when
      const box = container();
      field.mount(box);

      // then
      expect([...box.classes].sort()).toEqual([
        "tpay-field",
        "tpay-field--complete",
        "tpay-field--focus",
      ]);
    });

    it("toggles empty, focus and complete with the state", () => {
      // given
      const { box } = mountNumber();

      // when
      mockState.onMessage(
        state({ empty: false, focused: true, complete: true })
      );

      // then
      expect(box.classes.has("tpay-field--empty")).toBe(false);
      expect(box.classes.has("tpay-field--focus")).toBe(true);
      expect(box.classes.has("tpay-field--complete")).toBe(true);

      // when
      mockState.onMessage(state({ empty: true }));

      // then
      expect(box.classes.has("tpay-field--empty")).toBe(true);
      expect(box.classes.has("tpay-field--focus")).toBe(false);
      expect(box.classes.has("tpay-field--complete")).toBe(false);
    });

    it("marks only the container of the field the state is about", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      const number = container();
      const cvc = container();
      sf.generateField("number").mount(number);
      sf.generateField("cvc").mount(cvc);

      // when
      mockState.onMessage(state({ field: "cvc", focused: true }));

      // then
      expect(cvc.classes.has("tpay-field--focus")).toBe(true);
      expect(number.classes.has("tpay-field--focus")).toBe(false);
    });

    it("marks a field invalid once its error may show, in live mode", () => {
      // given
      const { box } = mountNumber({ validationMode: "live" });

      // when
      mockState.onMessage(state({ errorCode: "INCOMPLETE" }));

      // then
      expect(box.classes.has("tpay-field--invalid")).toBe(false);

      // when
      mockState.onMessage(state({ errorCode: "INCOMPLETE", showError: true }));

      // then
      expect(box.classes.has("tpay-field--invalid")).toBe(true);

      // when
      mockState.onMessage(state({ valid: true, complete: true }));

      // then
      expect(box.classes.has("tpay-field--invalid")).toBe(false);
    });

    it("does not mark a field invalid before tokenize, outside live mode", () => {
      // given
      const { box } = mountNumber();

      // when
      mockState.onMessage(
        state({ errorCode: "INVALID_NUMBER", showError: true })
      );

      // then
      expect(box.classes.has("tpay-field--invalid")).toBe(false);
    });

    it("marks the fields rejected by tokenize invalid until they become valid", async () => {
      // given
      const { sf, box } = mountNumber();
      mockState.reply = () => ({
        error: "invalid",
        errors: { number: "INVALID_NUMBER" },
      });

      // when
      await sf.tokenize().catch(() => {});

      // then
      expect(box.classes.has("tpay-field--invalid")).toBe(true);

      // when
      mockState.onMessage(state({ valid: true, complete: true }));

      // then
      expect(box.classes.has("tpay-field--invalid")).toBe(false);
    });

    it("moves the classes along when the field is mounted elsewhere", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      const field = sf.generateField("number");
      const first = container();
      const second = container();
      field.mount(first);

      // when
      field.mount(second);

      // then
      expect(first.classes.size).toBe(0);
      expect(second.classes.has("tpay-field")).toBe(true);
    });

    it("removes the classes on destroy", () => {
      // given
      const { sf, box } = mountNumber();

      // when
      sf.destroy();

      // then
      expect(box.classes.size).toBe(0);
    });
  });

  describe("change event", () => {
    it("tells the merchant which field changed and how", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");
      const listener = jest.fn();
      sf.on("change", listener);

      // when
      mockState.onMessage(
        state({
          empty: false,
          complete: true,
          errorCode: "INVALID_NUMBER",
          showError: true,
        })
      );

      // then
      expect(listener).toHaveBeenCalledWith({
        field: "number",
        empty: false,
        valid: false,
        complete: true,
        errorCode: "INVALID_NUMBER",
        invalid: false,
      });
    });

    it("reports a field invalid once its error may show, in live mode", () => {
      // given
      const sf = new SecureFields({ publicKey: "key", validationMode: "live" });
      sf.generateField("number");
      const listener = jest.fn();
      sf.on("change", listener);
      mockState.onMessage(state({ errorCode: "INCOMPLETE" }));
      listener.mockClear();

      // when
      mockState.onMessage(state({ errorCode: "INCOMPLETE", showError: true }));

      // then
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: "INCOMPLETE", invalid: true })
      );

      // when
      mockState.onMessage(state({ valid: true, complete: true }));

      // then
      expect(listener).toHaveBeenLastCalledWith(
        expect.objectContaining({ valid: true, invalid: false })
      );
    });

    it("reports the fields rejected by tokenize invalid", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");
      const listener = jest.fn();
      sf.on("change", listener);
      mockState.onMessage(state({ errorCode: "INVALID_NUMBER" }));
      listener.mockClear();
      mockState.reply = () => ({
        error: "invalid",
        errors: { number: "INVALID_NUMBER" },
      });

      // when
      await sf.tokenize().catch(() => {});

      // then
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ field: "number", invalid: true })
      );
    });

    it("stays quiet when only focus changes", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");
      const listener = jest.fn();
      sf.on("change", listener);
      mockState.onMessage(state());
      listener.mockClear();

      // when
      mockState.onMessage(state({ focused: true }));
      mockState.onMessage(state({ focused: true, showError: true }));

      // then
      expect(listener).not.toHaveBeenCalled();
    });

    it("stops calling a listener that was removed", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");
      const listener = jest.fn();
      const off = sf.on("change", listener);

      // when
      off();
      mockState.onMessage(state());

      // then
      expect(listener).not.toHaveBeenCalled();
    });

    it("ignores state of a field that was not generated", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");
      const listener = jest.fn();
      sf.on("change", listener);

      // when
      mockState.onMessage(state({ field: "cvc" }));
      mockState.onMessage(state({ field: "other" }));

      // then
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("clear", () => {
    it("clears all fields when no field is given", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      await sf.clear();

      // then
      expect(mockState.sent).toEqual([{ type: "clear", id: 1 }]);
    });

    it("clears only the given field", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("cvc");

      // when
      await sf.clear("cvc");

      // then
      expect(mockState.sent).toEqual([{ type: "clear", field: "cvc", id: 1 }]);
    });

    it("rejects for a field that was never generated", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      const result = sf.clear("cvc");

      // then
      await expect(result).rejects.toThrow('"cvc" was not generated');
    });
  });

  describe("focus", () => {
    it("focuses the iframe in the user gesture and asks the field to focus its input", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");

      // when
      const done = sf.focus("number");

      // then
      expect(mockState.iframes[0].focus).toHaveBeenCalledTimes(1);
      await done;
      expect(mockState.sent).toEqual([
        { type: "focus", field: "number", id: 1 },
      ]);
    });

    it("rejects for a field that was never generated", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });

      // when
      const result = sf.focus("number");

      // then
      await expect(result).rejects.toThrow('"number" was not generated');
    });
  });

  describe("destroy", () => {
    it("removes the field iframes and closes the connection", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("number");
      sf.generateField("cvc");

      // when
      sf.destroy();

      // then
      expect(
        mockState.iframes.every(
          (iframe) => iframe.remove.mock.calls.length === 1
        )
      ).toBe(true);
      expect(mockState.destroyConnection).toHaveBeenCalledTimes(1);
    });

    it("rejects a tokenize in flight", async () => {
      // given
      mockState.reply = () => null;
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      const pending = sf.tokenize();
      await Promise.resolve();

      // when
      sf.destroy();

      // then
      await expect(pending).rejects.toBeInstanceOf(DestroyedError);
    });

    it("rejects a tokenize that was still waiting for the orchestrator", async () => {
      // given
      // The real connection rejects its port when destroyed.
      mockState.portReady = new Promise<void>((_, reject) => {
        mockState.destroyConnection.mockImplementationOnce(() =>
          reject(new DestroyedError())
        );
      });
      const sf = new SecureFields({ publicKey: "key" });
      mountAll(sf);
      const pending = sf.tokenize();

      // when
      sf.destroy();

      // then
      await expect(pending).rejects.toBeInstanceOf(DestroyedError);
      expect(mockState.sent).toHaveLength(0);
    });

    it("rejects tokenize after it was destroyed, but clear and focus do nothing", async () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("cvc");
      sf.destroy();

      // when
      const tokenize = sf.tokenize();
      await sf.clear();
      await sf.focus("cvc");

      // then
      await expect(tokenize).rejects.toBeInstanceOf(DestroyedError);
      expect(mockState.sent).toHaveLength(0);
    });

    it("does not mount fields or generate new ones after it was destroyed", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      const field = sf.generateField("cvc");
      sf.destroy();

      // when / then
      expect(() => field.mount(container())).toThrow(DestroyedError);
      expect(() => sf.generateField("number")).toThrow(DestroyedError);
    });

    it("can be called twice", () => {
      // given
      const sf = new SecureFields({ publicKey: "key" });
      sf.generateField("cvc");
      sf.destroy();

      // when
      sf.destroy();

      // then
      expect(mockState.destroyConnection).toHaveBeenCalledTimes(1);
    });
  });
});
