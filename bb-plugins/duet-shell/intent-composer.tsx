import { useLayoutEffect, useReducer, useRef } from "react";
import {
  experimental_showErrorToast as showErrorToast, useBbNavigate, useRpc, useSdk, type NewThreadRequest,
} from "@get-bb/plugin-sdk/app";
import { useActiveIntent } from "./active-intent";
import { MANUAL } from "./agent-shelf";
import { setFirstLaunch, useFirstLaunch } from "./first-launch";
import { registerIntentDraft } from "./new-thread-entry";
import type { rpcContract } from "./server";
import { threadDestination } from "./tabs";
import { startThread, ThreadForm } from "./thread-form";
import { drafts } from "./ticket-drafts";

/** The New thread page of the selected tab. */
export function IntentComposer() {
  const intent = useActiveIntent();
  const launch = useFirstLaunch(intent?.id);
  if (!intent) {
    return <p role="status" style={{ padding: 24 }}>Select a workspace tab first.</p>;
  }
  const tab = intent.id;
  return (
    <div style={{ height: "100%", overflow: "auto", padding: "0 20px" }}>
      <div style={{ maxWidth: 780, margin: "clamp(28px, 20vh, 200px) auto 32px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <span style={{ fontSize: 19 }}>{intent.emoji}</span>
          <h2 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>{intent.name}</h2>
          {intent.name === tab ? null : <code style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{tab}</code>}
        </div>
        {launch?.state === "starting"
          ? <p role="status" style={{ fontSize: 14, color: "var(--muted-foreground)" }}>Starting {launch.agent}…</p>
          : <TicketForm key={tab} tab={tab} color={intent.color} failure={launch?.message} />}
      </div>
    </div>
  );
}

function TicketForm({ tab, color, failure }: { tab: string; color: string | null; failure?: string }) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const visible = useRef(false);
  const { key, agent: chosen } = drafts.ofTicket(tab);
  const [focusRequest, refocus] = useReducer((value: number) => value + 1, 1);
  useLayoutEffect(() => {
    visible.current = true;
    const unregister = registerIntentDraft(tab, refocus);
    return () => {
      visible.current = false;
      unregister();
    };
  }, [tab]);

  /** With BB's own controls the person decides everything, so the thread is BB's as it is. */
  async function startManually(request: NewThreadRequest): Promise<string> {
    // Recheck the displayed destination, never the server's last selected tab.
    const { intents, duetStatus } = await rpc.call("listIntents");
    if (duetStatus.state !== "ready") throw new Error(duetStatus.message);
    return (await sdk.threads.spawn({ ...request, ...threadDestination(intents, tab) })).id;
  }

  async function send(request: NewThreadRequest, agent: string) {
    setFirstLaunch(tab, null);
    const threadId = agent === MANUAL ? await startManually(request) : await startThread(rpc, { tab, agent, request });
    drafts.started(tab);
    // Navigation failure must not leave a sent draft ready for resubmission.
    if (!visible.current) return;
    try {
      navigate.toThread(threadId);
    } catch {
      const message = "Thread created. Open it from the thread list.";
      showErrorToast({ error: new Error(message), fallbackMessage: message });
    }
  }

  return <ThreadForm source={{ tab }} draftKey={key} color={color} agent={chosen} manual failure={failure}
    focusRequest={focusRequest} send={send} />;
}
