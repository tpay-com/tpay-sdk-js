import { CONNECT_TIMEOUT_MS } from "../config";
import { Handshake, PROTOCOL, SdkMessage } from "../protocol";
import type { OrchestratorMessage } from "../types/internal";
import { createIframe, whenBodyReady } from "../utils/iframe";
import { ConnectionError, DestroyedError } from "./errors";

type ConnectOptions = {
  url: URL;
  publicKey: string;
  onMessage: (data: OrchestratorMessage) => void;
};

export type OrchestratorConnection = {
  port: Promise<MessagePort>;
  destroy: () => void;
};

export function connectOrchestrator({
  url,
  publicKey,
  onMessage,
}: ConnectOptions): OrchestratorConnection {
  const iframe = createIframe(url);
  iframe.style.display = "none";
  iframe.tabIndex = -1;
  iframe.setAttribute("aria-hidden", "true");

  const abort = new AbortController();
  let channel: MessageChannel | null = null;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout>;
  let rejectPort: (reason: Error) => void = () => {};

  const port = new Promise<MessagePort>((resolve, reject) => {
    rejectPort = reject;
    timer = setTimeout(
      () => reject(new ConnectionError(url)),
      CONNECT_TIMEOUT_MS
    );

    iframe.addEventListener(
      "load",
      () => {
        channel = new MessageChannel();
        channel.port1.onmessage = ({
          data,
        }: MessageEvent<OrchestratorMessage>) => {
          if (data?.type === SdkMessage.READY) {
            clearTimeout(timer);
            resolve(channel!.port1);
          } else {
            onMessage(data);
          }
        };

        iframe.contentWindow?.postMessage(
          { type: Handshake.SDK_CONNECT, protocol: PROTOCOL, publicKey },
          url.origin,
          [channel.port2]
        );
      },
      { once: true, signal: abort.signal }
    );
  });
  port.catch(() => {});

  whenBodyReady((body) => {
    if (!destroyed) body.appendChild(iframe);
  });

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    abort.abort();
    if (channel) {
      channel.port1.onmessage = null;
      channel.port1.close();
    }
    iframe.remove();
    rejectPort(new DestroyedError());
  }

  return { port, destroy };
}
