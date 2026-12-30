import { useEffect, useState } from "react";
import type { Media } from "./file-types";
import { NoticeScreen } from "./notice-view";
import type { NoticeFile } from "./file-notice";

/** A video, a sound or a PDF in the browser's own player. What it can't play gets an explanation. */
export function MediaView({ file, media, version, name }: { file: NoticeFile; media: Media; version: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const url = `/api/v1/plugins/duet-shell/http/media?${new URLSearchParams({ address: file.address, v: version })}`;
  useEffect(() => setFailed(false), [url]);
  // The viewer reads the file in ranges, so a long book doesn't have to fit in memory first.
  if (failed || (media === "pdf" && navigator.pdfViewerEnabled === false)) return <NoticeScreen file={file} trouble={{ kind: "unplayable", what: media }} />;
  if (media === "pdf") return <iframe key={url} src={url} title={name} className="block h-full w-full border-0" />;
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      {media === "video"
        ? <video key={url} src={url} controls preload="metadata" aria-label={name} onError={() => setFailed(true)}
            className="max-h-[80vh] max-w-full rounded-md border border-border bg-black" />
        : <audio key={url} src={url} controls preload="metadata" aria-label={name} onError={() => setFailed(true)} className="w-full max-w-xl" />}
    </div>
  );
}
