import { useLayoutEffect, useReducer, useRef } from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_showErrorToast as showErrorToast,
  useBbNavigate,
  useRpc,
  useSdk,
  type NewThreadRequest,
} from "@get-bb/plugin-sdk/app";
import { useActiveIntent } from "./active-intent";
import { focusTicket, intentLabel, threadDestination } from "./intent-sections";
import { registerIntentDraft } from "./new-thread-entry";
import type { rpcContract } from "./server";

export function IntentComposer() {
  const intent = useActiveIntent();
  const tab = focusTicket(intent?.ticket);
  if (!intent || !tab) {
    return <p role="status" style={{ padding: 24 }}>Select an Intent Tab with a focus ticket.</p>;
  }
  const label = intentLabel(intent);
  const draftKey = `duet-shell:new-thread:${tab}:${intent.id}`;
  return (
    <div style={{ height: "100%", overflow: "auto", padding: "0 20px" }}>
      <div style={{ maxWidth: 780, margin: "clamp(28px, 20vh, 200px) auto 32px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <span style={{ fontSize: 19 }}>{intent.emoji}</span>
          <h2 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>{label}</h2>
          <code style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{tab}</code>
        </div>
        <Draft key={draftKey} draftKey={draftKey} tab={tab} intentId={intent.id} />
      </div>
    </div>
  );
}

function Draft({ draftKey, tab, intentId }: { draftKey: string; tab: string; intentId: string }) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const visible = useRef(false);
  const [focusRequest, refocus] = useReducer((value: number) => value + 1, 1);
  useLayoutEffect(() => {
    visible.current = true;
    const unregister = registerIntentDraft(intentId, refocus);
    return () => {
      visible.current = false;
      unregister();
    };
  }, [intentId]);

  async function submit(request: NewThreadRequest) {
    // Recheck the displayed destination, never the server's last selected tab.
    const { intents, duetStatus } = await rpc.call("listIntents");
    if (duetStatus.state !== "ready") throw new Error(duetStatus.message);
    const target = threadDestination(intents, tab, intentId);
    return sdk.threads.spawn({ ...request, ...target });
  }

  return (
    <NewThreadComposer
      draftKey={draftKey}
      layout="document"
      focusRequest={focusRequest}
      onSubmit={async (request) => {
        let thread;
        try {
          thread = await submit(request);
        } catch (error) {
          showErrorToast({ error, fallbackMessage: "Could not start the thread." });
          throw error;
        }
        // Navigation failure must not leave a sent draft ready for resubmission.
        if (!visible.current) return;
        try {
          navigate.toThread(thread.id);
        } catch {
          const message = "Thread created. Open it from the thread list.";
          showErrorToast({ error: new Error(message), fallbackMessage: message });
        }
      }}
    />
  );
}
