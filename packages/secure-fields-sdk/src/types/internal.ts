import type { FieldErrors, FieldType } from "../core/types";
import type { SdkMessage } from "../protocol";

export type ResponseMessage = {
  type: typeof SdkMessage.RESPONSE;
  id: number;
  result?: unknown;
  error?: string;
  errors?: FieldErrors;
};

export type StateMessage = {
  type: typeof SdkMessage.STATE;
  field: FieldType;
  empty: boolean;
  valid: boolean;
  complete: boolean;
  focused: boolean;
  errorCode: string | null;
  showError: boolean;
};

export type FieldsMessage = {
  type: typeof SdkMessage.FIELDS;
  fields: FieldType[];
};

export type OrchestratorMessage =
  | { type: typeof SdkMessage.READY }
  | StateMessage
  | FieldsMessage
  | ResponseMessage;
