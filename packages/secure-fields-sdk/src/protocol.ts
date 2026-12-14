export const PROTOCOL = "tpay-secure-fields/1";

export const Handshake = {
  SDK_CONNECT: "tpay:sdk-connect",
} as const;

export const SdkMessage = {
  READY: "ready",
  TOKENIZE: "tokenize",
  CLEAR: "clear",
  FOCUS: "focus",
  FIELDS: "fields",
  RESPONSE: "response",
  STATE: "state",
} as const;
