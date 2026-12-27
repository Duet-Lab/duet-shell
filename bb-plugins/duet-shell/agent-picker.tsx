import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";

type Props = {
  container: RefObject<HTMLDivElement | null>;
  tab?: string;
  name: string;
  choose: (name: string) => void;
  pending: boolean;
  error: string;
};

export const MANUAL = ":manual";

export function AgentPicker({ container, tab, name, choose, pending, error }: Props) {
  const rpc = useRpc<typeof rpcContract>();
  const [agents, setAgents] = useState<{ name: string; icon: string }[]>([]);
  const [loadError, setLoadError] = useState("");
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let live = true;
    setLoadError("");
    rpc.call("listAgents", tab ? { tab } : null).then(
      list => { if (live) setAgents(list); },
      () => { if (live) setLoadError("Cannot load Duet agents."); },
    );
    return () => { live = false; };
  }, [rpc, tab]);

  // BB 0.51 exposes picker values but no footer slot. Keep the permission
  // controls intact and fall back to a separate row if the layout changes.
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    function locate() {
      setFooter(root?.querySelector<HTMLElement>("[data-new-thread-footer]") ?? null);
    }
    locate();
    const observer = new MutationObserver(locate);
    observer.observe(root, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [container]);

  const picker = (
    <div data-duet-agent="" style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
      <select aria-label="Agent" value={name} onChange={event => choose(event.target.value)}
        style={{ fontSize: 13, fontWeight: 500, color: "inherit", background: "transparent",
          cursor: "pointer", maxWidth: "100%", padding: "4px 2px" }}>
        <option value="" disabled>Choose agent</option>
        {name && name !== MANUAL && !agents.some(a => a.name === name) && <option value={name}>{name}</option>}
        {agents.map(a => <option key={a.name} value={a.name}>{a.icon} {a.name}</option>)}
        <option value={MANUAL}>BB controls</option>
      </select>
      {pending && <span role="status" style={{ fontSize: 12 }}>Preparing…</span>}
      {error && <button type="button" onClick={() => choose(name)}>Retry</button>}
    </div>
  );
  return <>
    {footer && name !== MANUAL ? createPortal(picker, footer) : picker}
    {(error || loadError) && <p role="alert" style={{ fontSize: 13, padding: 8, color: "var(--destructive-text, #dc2626)", whiteSpace: "pre-wrap" }}>{error || loadError}</p>}
  </>;
}
