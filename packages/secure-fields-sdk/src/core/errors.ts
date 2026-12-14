import type { FieldErrors } from "./types";

export class TokenizeError extends Error {
  readonly errors: FieldErrors;

  constructor(message: string, errors: FieldErrors = {}) {
    super(message);
    this.name = "TokenizeError";
    this.errors = errors;
  }
}

export class ConnectionError extends Error {
  constructor(url: URL) {
    super(`Secure Fields could not connect to ${url.origin}`);
    this.name = "ConnectionError";
  }
}

export class DestroyedError extends Error {
  constructor() {
    super("Secure Fields instance was destroyed");
    this.name = "DestroyedError";
  }
}
