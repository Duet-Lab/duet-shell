import { useEffect, useState, type ReactNode } from "react";
import { experimental_Icon as Icon, experimental_showErrorToast as showErrorToast } from "@get-bb/plugin-sdk/app";
import { formatByteSize, noticeFor, type Notice, type NoticeFile, type Trouble } from "./file-notice";

const BUTTON = "inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border px-2 text-xs " +
  "text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";

export function CopyButton({ text, label = "Copy", title }: { text: string; label?: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1_500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className={BUTTON} title={title} onClick={() => {
      navigator.clipboard.writeText(text).then(
        () => setCopied(true),
        (error: unknown) => showErrorToast({ error, fallbackMessage: "The text isn't copied." }),
      );
    }}>
      <Icon name={copied ? "Check" : "Copy"} className="size-3" aria-hidden="true" />
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

function Facts({ file, notice }: { file: NoticeFile; notice: Notice }) {
  const row = (name: string, value: ReactNode) => (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 text-foreground">{value}</dd>
    </>
  );
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
      {row("File", <>
        <div className="break-words font-medium">{file.address}</div>
        <div className="mt-0.5 select-text break-all text-xs text-muted-foreground">{file.absolutePath}</div>
      </>)}
      {row("Type", <>
        <div>{notice.type} · {formatByteSize(file.size)}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{notice.how}</div>
      </>)}
      {row("Why", notice.why)}
      {row("What to do", notice.advice)}
    </dl>
  );
}

function ForAgent({ notice }: { notice: Notice }) {
  return (
    <div className="mt-5 rounded-lg border border-border bg-muted/35">
      <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
        <span>For an agent: paste it in a chat and add what you want</span>
        <CopyButton text={notice.forAgent} />
      </div>
      <pre className="whitespace-pre-wrap break-words px-3 py-2.5 font-sans text-xs leading-relaxed text-foreground">{notice.forAgent}</pre>
    </div>
  );
}

/** In place of a file that can't be shown: what it is, why, and what to do. */
export function NoticeScreen({ file, trouble }: { file: NoticeFile; trouble: Trouble }) {
  const notice = noticeFor(file, trouble);
  return (
    <div className="flex min-h-full items-start justify-center p-6 md:items-center">
      <section className="w-full max-w-xl" aria-label={notice.title}>
        <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-foreground">
          <Icon name="FileQuestion" className="size-4 text-muted-foreground" aria-hidden="true" />
          {notice.title}
        </h2>
        <Facts file={file} notice={notice} />
        <ForAgent notice={notice} />
      </section>
    </div>
  );
}

/** Above a text that is only read. `nudge` grows with every try to type: the bar answers it. */
export function ReadOnlyBar({ file, trouble, nudge = 0, children }: {
  file: NoticeFile; trouble: Trouble; nudge?: number; children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState(false);
  const notice = noticeFor(file, trouble);
  useEffect(() => {
    if (nudge === 0) return;
    setLit(true);
    const timer = window.setTimeout(() => setLit(false), 700);
    return () => window.clearTimeout(timer);
  }, [nudge]);
  return (
    <div className={`shrink-0 border-b border-border text-xs transition-colors duration-300 ${lit ? "bg-accent" : "bg-muted/35"}`}>
      <div className="flex min-h-9 flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-1.5" role="status">
        <Icon name="Lock" className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="font-medium text-foreground">Read-only</span>
        {children ?? <span className="min-w-0 text-muted-foreground">{notice.short}</span>}
        <span className="ml-auto flex items-center gap-1.5">
          <button type="button" className={BUTTON} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Less" : "Details"}
          </button>
          <CopyButton text={notice.forAgent} title="Copy the path and the reason, to paste to an agent" />
        </span>
      </div>
      {open ? (
        <div className="max-h-[50vh] overflow-auto border-t border-border bg-background px-4 py-4">
          <div className="max-w-xl"><Facts file={file} notice={notice} /><ForAgent notice={notice} /></div>
        </div>
      ) : null}
    </div>
  );
}
