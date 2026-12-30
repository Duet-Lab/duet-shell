import type { Extension } from "@codemirror/state";
import { browserDrafts } from "./draft-store";
import { DocumentSession, type DocumentIO } from "./document-session";
import type { Lock } from "./file-reader";

// The documents this window has open. They outlive the page that shows them, so that coming back to
// a tab brings the same text, cursor and undo history, and so that a save goes on after leaving.

/** Untouched documents nobody looks at, beyond which the oldest are let go. */
const KEEP_IDLE = 30;

const documents = new Map<string, Set<DocumentSession>>();
const drafts = browserDrafts();
/** The same for a window that is loaded again, so that it can pick up what it was typing. */
const windowId = (() => {
  const key = "duet-shell:window";
  try {
    const known = window.sessionStorage.getItem(key);
    if (known) return known;
    const made = Math.random().toString(36).slice(2, 12);
    window.sessionStorage.setItem(key, made);
    return made;
  } catch {
    return Math.random().toString(36).slice(2, 12);
  }
})();
const loadId = Date.now().toString(36);
let made = 0;

const all = () => [...documents.values()].flatMap((sessions) => [...sessions]);
const isOrphan = (owner: string) => owner.startsWith(`${windowId}:`) && !all().some((session) => session.owner === owner);

export interface OpenDocument {
  /** The canonical address of the file. */
  file: string;
  content: string;
  sha256: string;
  lock: Lock | null;
  io: Pick<DocumentIO, "save" | "read">;
  extensions: (session: () => DocumentSession) => Extension;
}

/** The document of a file: the one this window has, or a new one. A second view gets its own, as another window would. */
export function openDocument({ file, content, sha256, lock, io, extensions }: OpenDocument): DocumentSession {
  const sessions = documents.get(file) ?? new Set();
  const known = [...sessions].find((session) => !session.attached);
  if (known) {
    // The most recent stay the longest.
    sessions.delete(known);
    sessions.add(known);
    documents.delete(file);
    documents.set(file, sessions);
    return known;
  }
  const session: DocumentSession = new DocumentSession({
    file, content, sha256, lock, isOrphan, owner: `${windowId}:${loadId}:${++made}`,
    io: { ...io, drafts }, extensions: extensions(() => session),
  });
  sessions.add(session);
  documents.delete(file);
  documents.set(file, sessions);
  letGo();
  return session;
}

/** The document of a file that is waiting to be shown again, if this window has one. */
export const hasOpenDocument = (file: string): boolean => [...documents.get(file) ?? []].some((session) => !session.attached);

/** Let a document go for good. What isn't saved stays in the browser. */
export function closeDocument(session: DocumentSession): void {
  session.dispose();
  const sessions = documents.get(session.file);
  sessions?.delete(session);
  if (sessions?.size === 0) documents.delete(session.file);
}

function letGo() {
  const idle = all().filter((session) => !session.attached && !session.dirty && session.getStatus().problem === null && !session.getStatus().offered);
  for (const session of idle.slice(0, Math.max(0, idle.length - KEEP_IDLE))) closeDocument(session);
}

const saveAll = () => { for (const session of all()) if (session.dirty) void session.flush(); };

// A reload of the plugin runs this module again in the same window. The old documents must stop
// saving, or two of them would answer for one file; their text is in the browser for the new ones.
const HANDOVER = "__duetShellDocuments";
type Handover = Window & { [HANDOVER]?: () => void };
if (typeof window !== "undefined") {
  (window as Handover)[HANDOVER]?.();
  const onHide = () => { if (document.visibilityState === "hidden") saveAll(); };
  window.addEventListener("pagehide", saveAll);
  // Someone who goes to another program may ask an agent about this very text there.
  window.addEventListener("blur", saveAll);
  document.addEventListener("visibilitychange", onHide);
  (window as Handover)[HANDOVER] = () => {
    window.removeEventListener("pagehide", saveAll);
    window.removeEventListener("blur", saveAll);
    document.removeEventListener("visibilitychange", onHide);
    for (const session of all()) session.dispose();
    documents.clear();
  };
}
