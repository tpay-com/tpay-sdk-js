import { REQUEST_TIMEOUT_MS } from "../config";
import type { ResponseMessage } from "../types/internal";
import { TokenizeError } from "./errors";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type RequestClient = {
  request: <T>(type: string, payload?: Record<string, unknown>) => Promise<T>;
  settle: (response: ResponseMessage) => void;
  close: (reason: Error) => void;
};

export function createRequestClient(port: Promise<MessagePort>): RequestClient {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let closed: Error | null = null;

  async function request<T>(
    type: string,
    payload: Record<string, unknown> = {}
  ): Promise<T> {
    const connected = await port;
    if (closed) throw closed;
    const id = nextId++;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Secure Fields request "${type}" timed out`));
      }, REQUEST_TIMEOUT_MS);

      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      connected.postMessage({ ...payload, type, id });
    });
  }

  function settle({ id, result, error, errors }: ResponseMessage) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (error !== undefined) {
      entry.reject(
        new TokenizeError(error || "Secure Fields request failed", errors)
      );
    } else {
      entry.resolve(result);
    }
  }

  function close(reason: Error) {
    closed ??= reason;
    pending.forEach(({ reject, timer }) => {
      clearTimeout(timer);
      reject(reason);
    });
    pending.clear();
  }

  return { request, settle, close };
}
