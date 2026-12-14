// `crypto.randomUUID` exists only in secure contexts (https, localhost);
// `getRandomValues` also works on a plain http page, e.g. a dev server on a LAN address.
export function createId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
}
