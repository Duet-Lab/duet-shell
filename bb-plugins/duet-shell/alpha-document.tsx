import { useEffect, useRef, useState } from "react";
import { Markdown, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { parseAlphaLink } from "./alpha-links";
import { showAddress } from "./file-explorer";
import type { rpcContract } from "./server";

const LINK_ATTRIBUTES = ["data-duet-address", "role", "tabindex", "title"];

/** Open what an alpha path in a document leads to: a file beside the document, a folder in the explorer. */
export function useOpenAddress(intentId: string, onNotice: (text: string) => void): (address: string) => Promise<void> {
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const seq = useRef(0);
  useEffect(() => () => { ++seq.current; }, [intentId]);
  return async (address) => {
    const n = ++seq.current;
    onNotice("");
    try {
      const result = await rpc.call("alphaTarget", { intentId, address });
      if (seq.current !== n) return;
      // A folder has nothing to show in a side tab: it opens in the explorer.
      if ("folder" in result) showAddress(nav, intentId, result.folder);
      else if (!nav.experimental_openFilePreview(result.location ? { ...result, opener: "alpha-source" } : result))
        throw new Error("BB did not open the side tab.");
    } catch (err) { if (seq.current === n) onNotice(err instanceof Error ? err.message : String(err)); }
  };
}

// Keep BB's normal Markdown renderer (tables, lists, images and selection).
// Only an entire inline literal can be an address. Examples in fences stay inert.
// A literal becomes a link once Duet says it leads somewhere: `@scope/package`
// in a document about code looks like an address and isn't one.
export function AlphaDocument({ content, intentId }: {
  content: string; intentId: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rpc = useRpc<typeof rpcContract>();
  const [notice, setNotice] = useState("");
  const open = useOpenAddress(intentId, setNotice);
  const [known, setKnown] = useState<ReadonlySet<string>>(() => new Set());
  // Literals Duet has answered about. One still on its way to Duet is asked about again if this
  // effect starts over meanwhile, or it would stay plain text for good.
  const asked = useRef(new Set<string>());
  useEffect(() => { asked.current = new Set(); }, [content]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let current = true;
    const decorate = () => {
      const unasked: string[] = [];
      for (const code of Array.from(el.querySelectorAll("code"))) {
        if (code.closest("pre,a")) continue;
        const text = code.textContent ?? "";
        if (parseAlphaLink(text) && !asked.current.has(text)) {
          asked.current.add(text);
          unasked.push(text);
        }
        if (known.has(text)) {
          if (code.hasAttribute("data-duet-address")) continue;
          code.setAttribute("data-duet-address", "");
          code.setAttribute("role","link");
          code.setAttribute("tabindex","0");
          code.setAttribute("title","Open in a side tab");
        } else if (code.hasAttribute("data-duet-address")) {
          for (const a of LINK_ATTRIBUTES) code.removeAttribute(a);
        }
      }
      if (unasked.length === 0) return;
      rpc.call("knownAddresses", { addresses: unasked }).then(({ known: found }) => {
        if (!current) {
          for (const text of unasked) asked.current.delete(text);
        } else if (found.length > 0) setKnown(previous => new Set([...previous, ...found]));
      }, () => {
        // Asked again when the document changes; until then the text stays plain.
        for (const text of unasked) asked.current.delete(text);
      });
    };
    decorate();
    const observer = new MutationObserver(decorate);
    observer.observe(el,{ childList:true,characterData:true,subtree:true });
    return () => { current = false; observer.disconnect(); };
  }, [content,intentId,known,rpc]);
  return <>
    <style>{".duet-md-doc [data-duet-address]{text-decoration:underline;text-underline-offset:3px;color:var(--primary);cursor:pointer}"}</style>
    {notice && <p role="alert" className="sticky top-0 z-10 bg-background p-2 text-destructive">{notice}</p>}
    <div ref={ref} onClick={event => {
      const link = (event.target as Element).closest("[data-duet-address]");
      if (link) void open(link.textContent ?? "");
    }} onKeyDown={event => {
      if (event.key !== "Enter") return;
      const link = (event.target as Element).closest("[data-duet-address]");
      if (link) { event.preventDefault(); void open(link.textContent ?? ""); }
    }}><Markdown content={content} /></div>
  </>;
}
