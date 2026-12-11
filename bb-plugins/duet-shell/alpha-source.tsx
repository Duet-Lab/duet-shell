import { useLayoutEffect, useMemo, useRef } from "react";
import { experimental_FilePreview as FilePreview, type PluginFileOpenerProps } from "@get-bb/plugin-sdk/app";

type Range = { startLineNumber: number; endLineNumber: number };
function Passage({ content, range }: { content: string; range: Range }) {
  const scroll = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLElement>(null);
  const lines = useMemo(() => {
    const raw = content.replace(/\r\n?/g,"\n").split("\n");
    if (raw.at(-1) === "") raw.pop();
    return raw.map((text,i) => String(i+1).padStart(String(raw.length).length)+"  "+text);
  },[content]);
  const {startLineNumber:start, endLineNumber:end} = range;
  useLayoutEffect(() => {
    if (scroll.current && first.current) scroll.current.scrollTop +=
      first.current.getBoundingClientRect().top - scroll.current.getBoundingClientRect().top;
  },[content,range]);
  if (end > lines.length) return <p role="alert">The file has changed; the line range no longer exists.</p>;
  return <div ref={scroll} className="h-full min-h-0 overflow-auto" data-duet-source-scroll>
    <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",padding:"0 0.75rem",margin:0,fontSize:"0.85rem"}}>
      {start>1 ? lines.slice(0,start-1).join("\n")+"\n" : ""}<mark ref={first}
        style={{backgroundColor:"var(--accent)",color:"var(--accent-foreground)"}}
        data-duet-first={start} data-duet-last={end}>{lines.slice(start-1,end).join("\n")}</mark>{end<lines.length ? "\n"+lines.slice(end).join("\n") : ""}
    </pre>
  </div>;
}

// Use BB's file loader and tab chrome. Its default Markdown preview does not
// scroll to a source line. The targeted read-only body has its own viewport.
export function AlphaSource({ path, source, experimental_lineRange: range, Original }: PluginFileOpenerProps) {
  if (!range || source.kind !== "host" || !source.experimental_hostId) return <Original />;
  return <FilePreview target={{kind:"host",hostId:source.experimental_hostId,path}}
    renderPreview={({content}) => <Passage content={content} range={range} />} />;
}
