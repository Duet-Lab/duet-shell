import { diff, unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState, type Extension, type StateEffect, Transaction } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { relativeAddress } from "./addresses";
import { AlphaDocument, useOpenAddress } from "./alpha-document";
import type { DocumentSession, SaveAnswer, DiskAnswer, SessionStatus } from "./document-session";
import { EDITOR_CSS } from "./editor-css";
import { baseExtensions, type EditorMode, isPageName, languageFor, languageOf, modeExtensions, modeOf, pageOf } from "./editor-extensions";
import { formatByteSize, type NoticeFile, type Trouble } from "./file-notice";
import { parseMarkdownDocument } from "./frontmatter";
import { FrontmatterCard } from "./frontmatter-card";
import { addressesKnown, type Block, type PreviewHost, previewHost } from "./live-preview";
import { imageUrlFor, withImageUrls } from "./markdown-images";
import { CopyButton, ReadOnlyBar } from "./notice-view";
import { closeDocument, openDocument } from "./open-documents";
import { openSearchPanel, partOnly } from "./search-panel";
import type { AddressResult, rpcContract } from "./server";
import { decodeAs, decodeUtf8Part, type EncodingId, ENCODINGS, readOddText } from "./text-encoding";

export { hasOpenDocument } from "./open-documents";

type TextFile = Extract<AddressResult, { kind: "text" }>;
type BytesFile = Extract<AddressResult, { kind: "bytes" }>;

const noticeFile = (file: TextFile | BytesFile, size = file.size): NoticeFile => ({ address: file.canonical, absolutePath: file.absolutePath, size });

// -- The page around the editor --------------------------------------------------

/** The blocks of the preview that React draws, each into its place in the text. */
function blockStore() {
  let blocks: readonly { id: number; element: HTMLElement; block: Block }[] = [];
  let made = 0;
  const listeners = new Set<() => void>();
  const set = (next: typeof blocks) => {
    blocks = next;
    for (const listener of listeners) listener();
  };
  return {
    mount: (element: HTMLElement, block: Block) => set([...blocks, { id: ++made, element, block }]),
    unmount: (element: HTMLElement) => set(blocks.filter((row) => row.element !== element)),
    get: () => blocks,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Links, pictures and blocks of a document, for the editor that shows it. */
function useDocumentPage(canonical: string, intentId: string, view: { current: EditorView | null }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [notice, setNotice] = useState("");
  const openAddress = useOpenAddress(intentId, setNotice);
  const latest = useRef({ openAddress, navigate });
  latest.current = { openAddress, navigate };
  const [store] = useState(blockStore);
  const blocks = useSyncExternalStore(store.subscribe, store.get);
  const host = useMemo<PreviewHost>(() => {
    const known = new Set<string>();
    const asked = new Set<string>();
    return {
      mount: store.mount,
      unmount: store.unmount,
      imageUrl: (source) => imageUrlFor(canonical, source),
      isKnownAddress: (address) => known.has(address),
      askAddresses(addresses) {
        const fresh = addresses.filter((address) => !asked.has(address));
        if (fresh.length === 0) return;
        for (const address of fresh) asked.add(address);
        rpc.call("knownAddresses", { addresses: fresh }).then(({ known: found }) => {
          if (found.length === 0) return;
          for (const address of found) known.add(address);
          view.current?.dispatch({ effects: addressesKnown.of(null) });
        }, () => { for (const address of fresh) asked.delete(address); });
      },
      openAddress: (address) => void latest.current.openAddress(address),
      openLink(href) {
        setNotice("");
        if (/^(?:https?|mailto):/i.test(href)) {
          if (!latest.current.navigate.openUrl(href)) setNotice(`BB didn't open ${href}`);
          return;
        }
        if (href.startsWith("#")) {
          const current = view.current;
          if (current && !showHeading(current, href.slice(1))) setNotice(`There is no heading for ${href}`);
          return;
        }
        let decoded = href;
        try {
          decoded = decodeURIComponent(href);
        } catch {
          // Keep it as it is when it isn't percent-encoded.
        }
        const address = relativeAddress(canonical, decoded);
        if (address) void latest.current.openAddress(address);
        else setNotice(`This link doesn't lead to a file Duet knows: ${href}`);
      },
    };
  }, [canonical, rpc, store]);
  const portals = blocks.map(({ id, element, block }) => createPortal(
    <div className="duet-md-doc">
      {block.kind === "frontmatter"
        ? <FrontmatterCard {...parseMarkdownDocument(block.source)} />
        : <AlphaDocument intentId={intentId} content={withImageUrls(block.source, canonical)} />}
    </div>, element, String(id)));
  return { host, portals, notice };
}

const slug = (text: string) => text.toLowerCase().replace(/[`*_~]/g, "").replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s/g, "-");

function showHeading(view: EditorView, anchor: string): boolean {
  let wanted = anchor;
  try {
    wanted = decodeURIComponent(anchor);
  } catch {
    // Compare it as it is.
  }
  for (let number = 1; number <= view.state.doc.lines; number++) {
    const line = view.state.doc.line(number);
    const heading = /^#{1,6}\s+(.*?)\s*#*$/.exec(line.text);
    if (heading && slug(heading[1]!) === slug(wanted)) {
      view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: 12 }) });
      return true;
    }
  }
  return false;
}

/** Someone types into a text that can't be changed. Silence would look like a hang. */
const nudgeOnTyping = (nudge: () => void) => EditorView.domEventHandlers({
  keydown(event, view) {
    if (view.state.readOnly && !event.metaKey && !event.ctrlKey && (event.key.length === 1 || ["Backspace", "Delete", "Enter"].includes(event.key))) nudge();
    return false;
  },
});

/** Where a key belongs to something else: another field or editor, a dialog, BB's own preview beside the page. */
const NOT_OURS = "input,textarea,select,[contenteditable]:not([contenteditable='false']),.cm-editor,.monaco-editor," +
  "[aria-modal='true'],[role='dialog'],[role='menu'],[data-testid='thread-secondary-panel']";

/** On the outermost element of a file's page. */
export const FILE_PAGE = "data-duet-file-page";

/**
 * Search and save work before the text was ever clicked. Otherwise the browser's own search would
 * answer, and it doesn't see the lines the editor hasn't drawn.
 */
function usePageKeys(view: { current: EditorView | null }, save: (() => void) | null) {
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    // BB and the editor answer first or not at all: this one only takes what nobody has taken.
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || !view.current) return;
      const target = event.target instanceof Element ? event.target : null;
      const page = view.current.dom.closest(`[${FILE_PAGE}]`);
      // The focus stays on the row or the tab one has just clicked to open this file.
      if (!page?.contains(target) && target?.closest(NOT_OURS)) return;
      // With a Russian layout the key says "а" where the hand means F.
      const key = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace(/^Key/, "").toLowerCase();
      if (key === "s" && latest.current) latest.current();
      else if (key === "f" && view.current.dom.offsetParent !== null) {
        openSearchPanel(view.current);
      } else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view]);
}

/** Change how the text is shown and keep the line at the top of the screen where it is. */
function switchMode(view: EditorView, extension: Extension) {
  const { scrollTop } = view.scrollDOM;
  const effects: StateEffect<unknown>[] = [modeOf.reconfigure(extension)];
  if (scrollTop > 8) effects.push(EditorView.scrollIntoView(view.lineBlockAtHeight(scrollTop).from, { y: "start", yMargin: 0 }));
  view.dispatch({ effects });
}

function Shell({ editor, bars, notice, portals, hidden = false, children }: {
  editor: React.RefObject<HTMLDivElement | null>; bars?: ReactNode; notice: string; portals: ReactNode; hidden?: boolean; children?: ReactNode;
}) {
  return (
    <div className="duet-editor flex h-full min-h-0 flex-col text-sm leading-relaxed text-foreground" style={{ containerType: "inline-size" }}>
      <style>{EDITOR_CSS}</style>
      {bars}
      {notice ? <p role="alert" className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-destructive">{notice}</p> : null}
      <div ref={editor} className="min-h-0 flex-1" style={hidden ? { display: "none" } : undefined} />
      {children}
      {portals}
    </div>
  );
}

// -- A text that is edited -------------------------------------------------------

const ready = new WeakSet<DocumentSession>();
/** Only Duet's word that the file isn't there counts. A lost connection says nothing about it. */
const isGone = (error: unknown) => (error as { code?: string } | null)?.code === "not_found";

export function TextDocument({ file, intentId, mode, look, reload, onStatus, onLeft }: {
  file: TextFile;
  intentId: string;
  mode: EditorMode;
  /** Grows when the file may have changed on disk. */
  look: number;
  /** Grows when the person asks to load a page again. */
  reload: number;
  onStatus: (status: SessionStatus | null) => void;
  /** The file is gone or isn't a text any more, and nothing of the person's was in it. */
  onLeft: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const { canonical, name } = file;
  // A page is looked at in a frame and edited as source; only Markdown is edited formatted.
  const isPage = isPageName(name);
  const editorMode = isPage ? "source" : mode;
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [nudge, setNudge] = useState(0);
  const [comparing, setComparing] = useState(false);
  const page = useDocumentPage(canonical, intentId, view);
  const [session] = useState(() => openDocument({
    file: canonical, content: file.content, sha256: file.sha256, lock: file.lock,
    io: {
      save: async (content, expectedSha256): Promise<SaveAnswer> => {
        try {
          return await rpc.call("saveDocument", { intentId, address: canonical, content, expectedSha256 });
        } catch (error) {
          if (isGone(error)) return { outcome: "gone" };
          throw error;
        }
      },
      read: async (known): Promise<DiskAnswer> => {
        try {
          const disk = await rpc.call("openAddress", { intentId, address: canonical, ...(known ? { known } : {}) });
          return disk.kind === "same" ? { kind: "same" }
            : disk.kind === "text" ? { kind: "text", content: disk.content, sha256: disk.sha256, lock: disk.lock } : { kind: "other" };
        } catch (error) {
          if (isGone(error)) return { kind: "gone" };
          throw error;
        }
      },
    },
    extensions: (own) => baseExtensions(() => void own().flush()),
  }));
  const status = useSyncExternalStore(session.subscribe, session.getStatus);
  useEffect(() => onStatus(status), [onStatus, status]);
  useEffect(() => () => onStatus(null), [onStatus]);

  useLayoutEffect(() => {
    if (!parent.current) return;
    const own = new EditorView({
      state: session.state,
      parent: parent.current,
      dispatchTransactions(transactions, target) {
        target.update(transactions);
        session.changed(target.state, transactions);
      },
    });
    view.current = own;
    session.attach(own);
    own.dispatch({ effects: [
      modeOf.reconfigure(modeExtensions(editorMode)),
      pageOf.reconfigure([
        previewHost.of(page.host),
        nudgeOnTyping(() => setNudge((count) => count + 1)),
        EditorView.domEventHandlers({ blur: () => { if (session.dirty) void session.flush(); } }),
        EditorView.contentAttributes.of({ "aria-label": name }),
      ]),
    ] });
    if (session.scroll) own.dispatch({ effects: session.scroll as StateEffect<unknown> });
    if (!ready.has(session)) {
      languageFor(name).then((language) => {
        ready.add(session);
        // Through the session: the page may have been left while the language was loading.
        const spec = { effects: languageOf.reconfigure(language) };
        if (view.current === own) own.dispatch(spec);
        else ready.delete(session);
      }, () => {});
    }
    // A document from an earlier visit may be older than the file.
    session.refresh().catch(() => {});
    return () => {
      session.scroll = own.scrollSnapshot();
      session.detach(own);
      own.destroy();
      view.current = null;
    };
  }, [session]);

  usePageKeys(view, () => void session.flush());
  const shownMode = useRef(editorMode);
  useEffect(() => {
    if (!view.current || shownMode.current === editorMode) return;
    shownMode.current = editorMode;
    switchMode(view.current, modeExtensions(editorMode));
  }, [editorMode]);
  // What was just typed belongs to the page one turns to look at.
  useEffect(() => { if (isPage && mode === "preview" && session.dirty) void session.flush(); }, [isPage, mode, session]);

  useEffect(() => { if (look > 0) session.refresh().catch(() => {}); }, [session, look]);

  const { problem, offered, lock } = status;
  useEffect(() => { if (problem?.kind !== "conflict") setComparing(false); }, [problem?.kind]);
  // Without unsaved text there is nothing to hold on to: the page shows what is there now, or that nothing is.
  const left = (problem?.kind === "gone" || problem?.kind === "other") && !status.dirty;
  useEffect(() => {
    if (!left) return;
    closeDocument(session);
    onLeft();
  }, [left]);

  const canKeepBoth = useMemo(() => problem?.kind === "conflict" && session.canKeepBoth, [session, status]);
  const bars = <>
    {lock ? <ReadOnlyBar file={noticeFile(file, status.size)} trouble={{ kind: "locked", lock }} nudge={nudge} /> : null}
    {problem?.kind === "conflict" ? (
      <Bar tone="warning" text={canKeepBoth
        ? "This file changed on disk while you were typing. Nothing is overwritten. The changes are in different places, so both can stay."
        : "This file changed on disk while you were typing. Nothing is overwritten: choose which text stays. Undo brings the other one back."}>
        <BarButton onClick={() => setComparing(!comparing)}>{comparing ? "Back" : "Compare"}</BarButton>
        {canKeepBoth ? <BarButton onClick={() => void session.keepBoth()}>Keep both</BarButton> : null}
        <BarButton onClick={() => void session.keepMine()}>Keep mine</BarButton>
        <BarButton onClick={() => session.takeTheirs()}>Take the one on disk</BarButton>
      </Bar>
    ) : null}
    {status.dirty && (problem?.kind === "gone" || problem?.kind === "other") ? (
      <Bar tone="warning" text={problem.kind === "gone"
        ? "This file isn't here any more: it was moved, renamed or deleted. It won't be made again. Your text is still here."
        : "Something that isn't a text has taken this file's place. Your text is still here, and it won't be saved over it."}>
        <CopyButton text={session.content} label="Copy my text" />
      </Bar>
    ) : null}
    {offered && !problem ? (
      <Bar tone="info" text={`There is text from ${new Date(offered.at).toLocaleString()} that was never saved.`}>
        <BarButton onClick={() => void session.restoreDraft()}>Restore it</BarButton>
        <CopyButton text={offered.content} label="Copy it" />
        <BarButton onClick={() => session.discardDraft()}>Discard</BarButton>
      </Bar>
    ) : null}
  </>;
  const looking = isPage && mode === "preview";
  return (
    <Shell editor={parent} bars={bars} notice={page.notice} portals={page.portals} hidden={comparing || looking}>
      {comparing && problem?.kind === "conflict" ? <Comparison theirs={problem.theirs} mine={session.content} />
        // What was typed a moment ago is on its way to the disk, and the page is read from there.
        : looking && status.dirty && problem === null && status.failure === null
          ? <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-muted-foreground">Saving {name}…</div>
        : looking ? <PageView address={canonical} intentId={intentId} name={name} version={`${status.version}-${reload}`} /> : null}
    </Shell>
  );
}

/**
 * An HTML page as a browser shows it. It runs in a sandbox: it sees the files beside it, but not BB,
 * not the person's accounts and not what other pages keep.
 */
function PageView({ address, intentId, name, version, text }: {
  address: string; intentId: string; name: string; version: string;
  /** The page itself, when it is in an encoding BB wouldn't serve right. */
  text?: string;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [shown, setShown] = useState<{ key: string; url: string; folder: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    rpc.call("pagePreview", { intentId, address }).then(
      (page) => {
        if (gone) return;
        setFailure(null);
        setShown({ key: version, ...page });
      },
      (error: unknown) => { if (!gone) setFailure(error instanceof Error ? error.message : String(error)); },
    );
    return () => { gone = true; };
  }, [rpc, intentId, address, version]);
  if (failure !== null) return <p role="alert" className="p-6 text-sm text-destructive">{failure}</p>;
  if (shown === null) return <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-muted-foreground">Loading {name}…</div>;
  return (
    <iframe key={shown.key} title={name} sandbox="allow-scripts" className="min-h-0 w-full flex-1 border-0 bg-white"
      {...(text === undefined ? { src: shown.url } : { srcDoc: withBase(text, new URL(shown.folder, window.location.href).href) })} />
  );
}

/** The page's own links and pictures are looked for beside it, not beside BB. */
function withBase(text: string, folder: string): string {
  // With a base, a link to a place in the page would lead out of it, so the page follows those itself.
  const start = `<base href="${folder}"><script>addEventListener("click",function(e){` +
    `var a=e.target.closest&&e.target.closest('a[href^="#"]');if(!a)return;e.preventDefault();` +
    `var n=decodeURIComponent(a.getAttribute("href").slice(1));` +
    `var t=document.getElementById(n)||document.getElementsByName(n)[0];if(t)t.scrollIntoView();else if(!n)scrollTo(0,0)})</script>`;
  // Anything before the doctype would make the browser read the page by the rules of the nineties.
  for (const place of [/<head[^>]*>/i, /<html[^>]*>/i, /<!doctype[^>]*>/i]) {
    if (place.test(text)) return text.replace(place, (tag) => tag + start);
  }
  return start + text;
}

function Bar({ tone, text, children }: { tone: "warning" | "info"; text: string; children: ReactNode }) {
  return (
    <div role={tone === "warning" ? "alert" : "status"}
      className={`flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-1.5 text-xs text-foreground ${tone === "warning" ? "bg-warning/15" : "bg-muted/50"}`}>
      <span className="min-w-0 flex-1 basis-64">{text}</span>
      <span className="flex flex-wrap items-center gap-1.5">{children}</span>
    </div>
  );
}

function BarButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick}
      className="inline-flex h-6 items-center rounded-md border border-border bg-background px-2 text-xs text-foreground transition-colors hover:bg-muted">
      {children}
    </button>
  );
}

/** Both versions in one text: what only the disk has is red, what only the editor has is green. */
function Comparison({ theirs, mine }: { theirs: string; mine: string }) {
  const parent = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!parent.current) return;
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: mine,
        extensions: [
          EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping, modeExtensions("source"),
          unifiedMergeView({ original: theirs, mergeControls: false, gutter: false, collapseUnchanged: { margin: 3, minSize: 6 } }),
        ],
      }),
    });
    return () => view.destroy();
  }, [theirs, mine]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="shrink-0 px-4 pt-2.5 text-xs text-muted-foreground">Red is only on disk, green is only in your text.</p>
      <div ref={parent} className="min-h-0 flex-1" />
    </div>
  );
}

// -- A text that is only read ------------------------------------------------------

class RestOfFile extends WidgetType {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  override eq(other: RestOfFile) {
    return other.text === this.text;
  }
  toDOM() {
    const element = document.createElement("div");
    element.className = "cm-lp-dim";
    element.style.cssText = "padding: 14px 16px; text-align: center; font-family: var(--font-sans, inherit);";
    element.textContent = this.text;
    return element;
  }
}

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/** The notes about the rest of a long file, above and below its part. */
const restOf = new Compartment();
function restNotes(file: BytesFile, length: number): Extension {
  const notes = [
    ...(file.from > 0 ? [{ at: 0, side: -1, text: `${formatByteSize(file.from)} before this` }] : []),
    ...(file.to < file.size ? [{ at: length, side: 1, text: `${formatByteSize(file.size - file.to)} more after this` }] : []),
  ];
  return EditorView.decorations.of(Decoration.set(notes.map(({ at, side, text }) =>
    Decoration.widget({ widget: new RestOfFile(text), block: true, side }).range(at))));
}

export function RawText({ file, intentId, mode, reload, onPart }: {
  file: BytesFile; intentId: string; mode: EditorMode; reload: number; onPart: (part: "start" | "end") => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [nudge, setNudge] = useState(0);
  const [chosen, setChosen] = useState<EncodingId | null>(null);
  const page = useDocumentPage(file.canonical, intentId, view);
  const isPart = file.from > 0 || file.to < file.size;
  const isEnd = file.from > 0;
  const isPage = isPageName(file.name) && !isPart;
  const editorMode = isPageName(file.name) ? "source" : mode;
  const bytes = useMemo(() => bytesOf(file.base64), [file.base64]);
  const plain = useMemo(() => isPart ? decodeUtf8Part(bytes) : null, [bytes, isPart]);
  const odd = useMemo(() => plain === null ? readOddText(bytes) : null, [bytes, plain]);
  const encoding = chosen ?? (odd?.kind === "encoding" ? odd.encoding : null);
  const text = useMemo(() => encoding ? decodeAs(bytes, encoding) : plain ?? (odd?.kind === "damaged" ? odd.text : ""), [bytes, encoding, plain, odd]);
  const places = !encoding && odd?.kind === "damaged" ? odd.places : [];

  const shownText = useRef(text);
  useLayoutEffect(() => {
    if (!parent.current) return;
    shownText.current = text;
    const state = EditorState.create({
      doc: text,
      extensions: [
        EditorState.readOnly.of(true), baseExtensions(() => {}), previewHost.of(page.host), restOf.of([]),
        nudgeOnTyping(() => setNudge((count) => count + 1)), EditorView.contentAttributes.of({ "aria-label": file.name }),
      ],
    });
    const own = new EditorView({ parent: parent.current, state });
    view.current = own;
    own.dispatch({ effects: [
      modeOf.reconfigure(modeExtensions(editorMode, !isEnd)), pageOf.reconfigure(partOnly.of(isPart)), restOf.reconfigure(restNotes(file, state.doc.length)),
    ] });
    // The end of a log is what one came for.
    if (isEnd) own.dispatch({ effects: EditorView.scrollIntoView(state.doc.length, { y: "end" }) });
    let gone = false;
    languageFor(file.name).then((language) => { if (!gone) own.dispatch({ effects: languageOf.reconfigure(language) }); }, () => {});
    return () => {
      gone = true;
      own.destroy();
      view.current = null;
    };
    // Another part is another text. The same part that has changed is updated below.
  }, [file.name, isEnd, isPart]);

  // A log grows while it is read. Only what is new is put in, so the search, the selection and the place stay.
  useEffect(() => {
    const own = view.current;
    if (!own) return;
    if (shownText.current === text) {
      // The start of a log stays the same while its end grows.
      own.dispatch({ effects: restOf.reconfigure(restNotes(file, own.state.doc.length)) });
      return;
    }
    shownText.current = text;
    const { scrollTop, scrollHeight, clientHeight } = own.scrollDOM;
    const atEnd = isEnd && scrollHeight - scrollTop - clientHeight < 40;
    const next = own.state.toText(text);
    const current = own.state.doc;
    own.dispatch({
      changes: diff(current.toString(), next.toString(), { scanLimit: 500, timeout: 200 })
        .map(({ fromA, toA, fromB, toB }) => ({ from: fromA, to: toA, insert: next.slice(fromB, toB) })),
      annotations: Transaction.addToHistory.of(false),
      effects: [restOf.reconfigure(restNotes(file, next.length)), ...(atEnd ? [EditorView.scrollIntoView(next.length, { y: "end" })] : [])],
    });
  }, [text, file, isEnd]);

  usePageKeys(view, () => setNudge((count) => count + 1));
  const shownMode = useRef(editorMode);
  useEffect(() => {
    if (!view.current || shownMode.current === editorMode) return;
    shownMode.current = editorMode;
    switchMode(view.current, modeExtensions(editorMode, !isEnd));
  }, [editorMode]);

  const place = useRef(-1);
  const goTo = useCallback((step: number) => {
    const own = view.current;
    if (!own || places.length === 0) return;
    place.current = (place.current + step + places.length) % places.length;
    // The editor counts every line break as one character.
    const at = text.slice(0, places[place.current]).replace(/\r\n?/g, "\n").length;
    own.dispatch({ selection: { anchor: at, head: Math.min(at + 1, own.state.doc.length) }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    own.focus();
  }, [places, text]);

  const trouble: Trouble = isPart
    ? { kind: "long", from: file.from, to: file.to, ...(encoding ? { encoding } : {}) }
    : encoding
      ? { kind: "encoding", encoding, source: chosen ? "chosen" : odd?.kind === "encoding" ? odd.source : "guess" }
      : { kind: "damaged", places: places.length };
  const sure = !chosen && odd?.kind === "encoding" && odd.source !== "guess";
  const choice = encoding || places.length > 0 ? (
    <label className="inline-flex items-center gap-1.5 text-muted-foreground">
      {encoding ? <span>{chosen ? "shown as" : sure ? "in" : "looks like"}</span> : <span>UTF-8, {places.length === 1 ? "1 damaged place" : `${places.length} damaged places`}</span>}
      <select value={encoding ?? ""} aria-label="Encoding" title="Changes only how the text is shown. The file stays as it is."
        className="h-6 max-w-56 rounded-md border border-border bg-background px-1.5 text-xs text-foreground"
        onChange={(event) => setChosen(event.target.value ? event.target.value as EncodingId : null)}>
        {encoding ? null : <option value="">UTF-8</option>}
        {odd?.kind === "damaged" && encoding ? <option value="">UTF-8</option> : null}
        {ENCODINGS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  ) : null;
  const bar = (
    <ReadOnlyBar file={noticeFile(file)} trouble={trouble} nudge={nudge}>
      {isPart ? (
        <span className="inline-flex flex-wrap items-center gap-1.5 text-muted-foreground">
          <span>{formatByteSize(file.size)}, showing the {file.from === 0 ? "first" : "last"} {formatByteSize(file.to - file.from)}</span>
          <BarButton onClick={() => onPart("start")}>Start</BarButton>
          <BarButton onClick={() => onPart("end")}>End</BarButton>
        </span>
      ) : null}
      {choice}
      {places.length > 0 ? <span className="inline-flex gap-1"><BarButton onClick={() => goTo(-1)}>↑</BarButton><BarButton onClick={() => goTo(1)}>↓</BarButton></span> : null}
    </ReadOnlyBar>
  );
  const looking = isPage && mode === "preview";
  return (
    <Shell editor={parent} bars={bar} notice={page.notice} portals={page.portals} hidden={looking}>
      {looking ? <PageView address={file.canonical} intentId={intentId} name={file.name} version={`${file.version}-${encoding}-${reload}`} text={text} /> : null}
    </Shell>
  );
}
