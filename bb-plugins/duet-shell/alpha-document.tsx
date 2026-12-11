import { useEffect, useRef, useState } from "react";
import { Markdown, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { parseAlphaAddress } from "./alpha-links";
import type { rpcContract } from "./server";

// Keep BB's normal Markdown renderer (tables, lists, images and selection).
// Only an entire inline literal can be an address. Examples in fences stay inert.
export function AlphaDocument({ content, intentId, root }: {
  content: string; intentId: string; root: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const decorate = () => {
      for (const code of Array.from(el.querySelectorAll("code"))) {
        if (code.closest("pre,a")) continue;
        const valid = parseAlphaAddress(code.textContent ?? "")?.root === root;
        if (valid) {
          code.setAttribute("data-duet-address", "");
          code.setAttribute("role","link");
          code.setAttribute("tabindex","0");
          code.setAttribute("title","Open in a side tab");
        } else if (code.hasAttribute("data-duet-address")) {
          for (const a of ["data-duet-address","role","tabindex","title"]) code.removeAttribute(a);
        }
      }
    };
    decorate();
    const observer = new MutationObserver(decorate);
    observer.observe(el,{ childList:true,characterData:true,subtree:true });
    return () => { observer.disconnect(); ++seq.current; };
  }, [content,root,intentId]);
  const open = async (address: string) => {
    const n = ++seq.current;
    setNotice("");
    try {
      const result = await rpc.call("alphaTarget", { intentId, address });
      if (seq.current === n && !nav.experimental_openFilePreview(result.location ? {...result,opener:"alpha-source"} : result))
        throw new Error("BB did not open the side tab.");
    } catch (err) { if (seq.current === n) setNotice(err instanceof Error ? err.message : String(err)); }
  };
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
