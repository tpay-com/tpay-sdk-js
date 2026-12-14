export type FieldType = "number" | "expiry" | "cvc";

export type ValidationMode = "live" | "tokenize";

export type Stage = "production" | "sandbox";

export type SecureFieldsProps = {
  publicKey: string;
  styles?: Record<string, string>;
  validationMode?: ValidationMode;
  /**
   * Which Tpay environment the fields are loaded from. Use `"sandbox"` with a
   * sandbox public key to test. Defaults to `"production"`.
   */
  stage?: Stage;
};

export type SecureField = {
  mount: (container: Element) => void;
};

export type FieldChange = {
  field: FieldType;
  empty: boolean;
  valid: boolean;
  complete: boolean;
  errorCode: string | null;
  invalid: boolean;
};

export type SecureFieldsEvents = {
  change: (change: FieldChange) => void;
};

export type FieldErrors = Partial<Record<FieldType, string>>;

export type TokenizeResult = {
  card: string;
  brand: string | null;
  last4: string;
};
