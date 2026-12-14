import type { Stage } from "./core/types";

export const TPAY_URLS: Readonly<Record<Stage, string>> = Object.freeze({
  production: "https://cards.tpay.com/v1/",
  sandbox: "https://cards.sandbox.tpay.com/v1/",
});
export const CONNECT_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 30_000;
