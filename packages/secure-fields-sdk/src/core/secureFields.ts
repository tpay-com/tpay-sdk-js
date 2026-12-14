import { CONNECT_TIMEOUT_MS, TPAY_URLS } from "../config";
import { SdkMessage } from "../protocol";
import type { OrchestratorMessage, StateMessage } from "../types/internal";
import { createId } from "../utils/id";
import { createIframe } from "../utils/iframe";
import { ConnectionError, DestroyedError, TokenizeError } from "./errors";
import {
  connectOrchestrator,
  type OrchestratorConnection,
} from "./orchestratorConnection";
import { createRequestClient, type RequestClient } from "./requestClient";
import type {
  FieldChange,
  FieldType,
  SecureField,
  SecureFieldsEvents,
  SecureFieldsProps,
  Stage,
  TokenizeResult,
  ValidationMode,
} from "./types";

const FIELD_TYPES: readonly FieldType[] = ["number", "expiry", "cvc"];

const FIELD_CLASS = "tpay-field";

type FieldView = {
  empty: boolean;
  focus: boolean;
  invalid: boolean;
  complete: boolean;
};

const INITIAL_VIEW: FieldView = {
  empty: true,
  focus: false,
  invalid: false,
  complete: false,
};

const VIEW_FLAGS = Object.keys(INITIAL_VIEW) as (keyof FieldView)[];

const applyView = (container: Element, view: FieldView) => {
  container.classList.add(FIELD_CLASS);
  VIEW_FLAGS.forEach((flag) =>
    container.classList.toggle(`${FIELD_CLASS}--${flag}`, view[flag])
  );
};

const clearView = (container: Element) => {
  container.classList.remove(
    FIELD_CLASS,
    ...VIEW_FLAGS.map((flag) => `${FIELD_CLASS}--${flag}`)
  );
};

const isTokenizeResult = (value: unknown): value is TokenizeResult => {
  const { card, brand, last4 } = (value ?? {}) as Partial<TokenizeResult>;
  return (
    typeof card === "string" &&
    card !== "" &&
    typeof last4 === "string" &&
    (brand === null || typeof brand === "string")
  );
};

const isStage = (value: unknown): value is Stage =>
  typeof value === "string" && Object.hasOwn(TPAY_URLS, value);

const ignoreDestroyed = (error: unknown) => {
  if (!(error instanceof DestroyedError)) throw error;
};

type Link = {
  connection: OrchestratorConnection;
  requests: RequestClient;
};

type GeneratedField = {
  iframe: HTMLIFrameElement;
  handle: SecureField;
  container: Element | null;
  view: FieldView;
  state: Omit<FieldChange, "invalid"> | null;
  change: FieldChange | null;
};

export class SecureFields {
  readonly #publicKey: string;
  readonly #styles: Record<string, string>;
  readonly #validationMode: ValidationMode;
  readonly #baseUrl: URL;
  #instance: string | null = null;
  readonly #fields = new Map<FieldType, GeneratedField>();
  #link: Link | null = null;
  #tokenizing: Promise<TokenizeResult> | null = null;
  #readyFields = new Set<FieldType>();
  readonly #readyChecks = new Set<() => void>();
  readonly #listeners = new Set<SecureFieldsEvents["change"]>();
  #destroyed = false;

  constructor({
    publicKey,
    styles = {},
    validationMode = "tokenize",
    stage = "production",
  }: SecureFieldsProps) {
    if (!isStage(stage)) {
      throw new Error(
        `Unknown Secure Fields stage "${String(stage)}", expected "production" or "sandbox"`
      );
    }
    this.#baseUrl = new URL(TPAY_URLS[stage]);
    this.#publicKey = publicKey;
    this.#styles = styles;
    this.#validationMode = validationMode;
  }

  generateField(field: FieldType): SecureField {
    this.#assertAlive();
    const existing = this.#fields.get(field);
    if (existing) return existing.handle;

    this.#connect();
    const url = this.#url(`fields/${field}`);
    Object.entries(this.#styles).forEach(([key, value]) =>
      url.searchParams.append(`style[${key}]`, value)
    );

    const iframe = createIframe(url);
    iframe.style.width = "100%";
    iframe.style.height = "100%";
    iframe.style.visibility = "hidden";

    const generated: GeneratedField = {
      iframe,
      container: null,
      view: { ...INITIAL_VIEW },
      state: null,
      change: null,
      handle: {
        mount: (container) => {
          this.#assertAlive();
          if (iframe.parentElement !== container) container.appendChild(iframe);
          if (generated.container && generated.container !== container) {
            clearView(generated.container);
          }
          generated.container = container;
          applyView(container, generated.view);
        },
      },
    };
    this.#fields.set(field, generated);
    return generated.handle;
  }

  on<E extends keyof SecureFieldsEvents>(
    event: E,
    listener: SecureFieldsEvents[E]
  ): () => void {
    this.#assertAlive();
    if (event !== "change") throw new Error(`Unknown event "${event}"`);
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async ready(): Promise<void> {
    this.#assertAlive();
    await this.#connect().connection.port;
    await new Promise<void>((resolve, reject) => {
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        this.#readyChecks.delete(check);
        settle();
      };
      const check = () => {
        if (this.#destroyed) {
          finish(() => reject(new DestroyedError()));
        } else if (Array.from(this.#fields.keys()).every(this.#isReady)) {
          finish(resolve);
        }
      };
      const timer = setTimeout(
        () => finish(() => reject(new ConnectionError(this.#baseUrl))),
        CONNECT_TIMEOUT_MS
      );
      this.#readyChecks.add(check);
      check();
    });
  }

  tokenize(): Promise<TokenizeResult> {
    if (this.#destroyed) return Promise.reject(new DestroyedError());
    this.#tokenizing ??= this.#tokenize().finally(() => {
      this.#tokenizing = null;
    });
    return this.#tokenizing;
  }

  async clear(field?: FieldType): Promise<void> {
    if (this.#destroyed) return;
    if (field !== undefined) this.#assertGenerated(field);

    const targets = field
      ? [field]
      : FIELD_TYPES.filter((f) => this.#fields.has(f));
    targets.forEach((target) => this.#mark(target, { invalid: false }));

    await this.#request(SdkMessage.CLEAR, field ? { field } : {}).catch(
      ignoreDestroyed
    );
  }

  async focus(field: FieldType): Promise<void> {
    if (this.#destroyed) return;
    const { iframe } = this.#assertGenerated(field);

    iframe.focus();
    await this.#request(SdkMessage.FOCUS, { field }).catch(ignoreDestroyed);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#readyChecks.forEach((check) => check());

    this.#link?.requests.close(new DestroyedError());
    this.#link?.connection.destroy();
    this.#fields.forEach(({ iframe, container }) => {
      iframe.remove();
      if (container) clearView(container);
    });
    this.#fields.clear();
    this.#listeners.clear();
  }

  readonly #isReady = (field: FieldType) => this.#readyFields.has(field);

  #assertAlive() {
    if (this.#destroyed) throw new DestroyedError();
  }

  #assertGenerated(field: FieldType): GeneratedField {
    const generated = this.#fields.get(field);
    if (!generated) {
      throw new Error(`Secure Field "${field}" was not generated`);
    }
    return generated;
  }

  #connect(): Link {
    if (!this.#link) {
      const connection = connectOrchestrator({
        url: this.#url("orchestrator"),
        publicKey: this.#publicKey,
        onMessage: (data) => this.#handle(data),
      });
      this.#link = {
        connection,
        requests: createRequestClient(connection.port),
      };
    }
    return this.#link;
  }

  #request<T>(type: string, payload?: Record<string, unknown>): Promise<T> {
    return this.#connect().requests.request<T>(type, payload);
  }

  async #tokenize(): Promise<TokenizeResult> {
    try {
      const result = await this.#request<unknown>(SdkMessage.TOKENIZE);
      if (!isTokenizeResult(result)) {
        throw new Error("Secure Fields returned no card");
      }
      this.#fields.forEach((_, field) => this.#mark(field, { invalid: false }));
      return result;
    } catch (error) {
      if (error instanceof TokenizeError) {
        (Object.keys(error.errors) as FieldType[]).forEach((field) =>
          this.#mark(field, { invalid: true })
        );
      }
      throw error;
    }
  }

  #url(path: string): URL {
    const url = new URL(path, this.#baseUrl);
    url.searchParams.set("instance", (this.#instance ??= createId()));
    url.searchParams.set("clientKey", this.#publicKey);
    return url;
  }

  #mark(field: FieldType, patch: Partial<FieldView>) {
    const generated = this.#fields.get(field);
    if (!generated) return;
    const wasInvalid = generated.view.invalid;
    generated.view = { ...generated.view, ...patch };
    if (generated.container) applyView(generated.container, generated.view);
    if (generated.view.invalid !== wasInvalid) this.#emitChange(generated);
  }

  #emitChange(generated: GeneratedField) {
    if (!generated.state) return;
    const next: FieldChange = {
      ...generated.state,
      invalid: generated.view.invalid,
    };
    const { change } = generated;
    const keys = Object.keys(next) as (keyof FieldChange)[];
    if (change && keys.every((key) => change[key] === next[key])) return;
    generated.change = next;
    this.#listeners.forEach((listener) => listener({ ...next }));
  }

  #onState(state: StateMessage) {
    const { field, empty, valid, complete, focused, errorCode } = state;
    const generated = this.#fields.get(field);
    if (!generated) return;

    generated.state = { field, empty, valid, complete, errorCode };
    this.#mark(field, {
      empty,
      complete,
      focus: focused,
      ...(this.#validationMode === "live"
        ? { invalid: state.showError }
        : valid && { invalid: false }),
    });
    this.#emitChange(generated);
  }

  #handle(data: OrchestratorMessage) {
    switch (data?.type) {
      case SdkMessage.STATE:
        this.#onState(data);
        break;
      case SdkMessage.FIELDS:
        this.#readyFields = new Set(
          Array.isArray(data.fields)
            ? data.fields.filter((field) => FIELD_TYPES.includes(field))
            : []
        );
        this.#fields.forEach(({ iframe }, field) => {
          iframe.style.visibility = this.#readyFields.has(field)
            ? "visible"
            : "hidden";
        });
        this.#readyChecks.forEach((check) => check());
        break;
      case SdkMessage.RESPONSE:
        this.#link?.requests.settle(data);
        break;
    }
  }
}
