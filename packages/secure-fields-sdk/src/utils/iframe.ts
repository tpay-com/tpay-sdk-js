export function createIframe(url: URL): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.src = url.toString();
  iframe.style.border = "none";
  return iframe;
}

export function whenBodyReady(callback: (body: HTMLElement) => void) {
  if (document.body) {
    callback(document.body);
  } else {
    document.addEventListener(
      "DOMContentLoaded",
      () => callback(document.body),
      {
        once: true,
      }
    );
  }
}
