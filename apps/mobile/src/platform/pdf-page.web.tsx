import * as Arr from "effect/Array";
import { useEffect, useState } from "react";
import type { PdfPageProps } from "./pdf-page";

export function PdfPage(props: PdfPageProps) {
  const [unavailable, setUnavailable] = useState(false);
  if (navigator.pdfViewerEnabled === false || unavailable === true) {
    return (
      <a
        className="text-primary underline"
        href={`data:application/pdf;base64,${props.pdf}`}
        download="preview.pdf"
      >
        {props.downloadLabel}
      </a>
    );
  }
  return <EmbeddedPage {...props} onRenderError={() => setUnavailable(true)} />;
}

function EmbeddedPage({ pdf, accessibilityLabel, onRenderError }: PdfPageProps) {
  const [visible, setVisible] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(
      new Blob([Uint8Array.fromBase64(pdf)], { type: "application/pdf" }),
    );
    setPending(url);
  }, [pdf]);
  return (
    <div className="relative aspect-[210/297]">
      {Arr.map([visible, pending], (url) =>
        url === null ? null : (
          <Frame
            key={url}
            url={url}
            title={accessibilityLabel}
            hidden={url !== visible}
            onReady={() => {
              setVisible(url);
              setPending(null);
            }}
            onError={onRenderError}
          />
        ),
      )}
    </div>
  );
}

function Frame({
  url,
  title,
  hidden,
  onReady,
  onError,
}: {
  url: string;
  title: string;
  hidden: boolean;
  onReady: () => void;
  onError: () => void;
}) {
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <object
      type="application/pdf"
      aria-label={title}
      title={title}
      data={`${url}#toolbar=0&view=Fit`}
      onLoad={onReady}
      ref={(node) => {
        if (node === null) return;
        node.addEventListener("error", onError);
        return () => node.removeEventListener("error", onError);
      }}
      className={hidden ? "invisible absolute inset-0 size-full" : "absolute inset-0 size-full"}
    />
  );
}
