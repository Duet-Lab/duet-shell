import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_showErrorToast as showErrorToast,
  useBbNavigate,
  useRpc,
  useSdk,
  type NewThreadRequest,
} from "@get-bb/plugin-sdk/app";
import { useActiveIntent } from "./active-intent";
import { threadDestination } from "./tabs";
import { registerIntentDraft } from "./new-thread-entry";
import { AgentPicker, MANUAL } from "./agent-picker";
import type { AgentTarget } from "./agent-environment";
import type { rpcContract } from "./server";

// Window-local, just like the restored page. Agent changes never key the editor.
const chosenAgents = new Map<string, string>();

// The first prompt of a ticket whose manager didn't start. The person sends it from here to anyone.
let unsent: Readonly<Record<string, string>> = {};
const listeners = new Set<() => void>();

export function keepPrompt(tab: string, prompt: string) {
  unsent = { ...unsent, [tab]: prompt };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function IntentComposer() {
  const intent = useActiveIntent();
  const kept = useSyncExternalStore(subscribe, () => unsent);
  if (!intent) {
    return <p role="status" style={{ padding: 24 }}>Select a workspace tab first.</p>;
  }
  const tab = intent.id;
  const draftKey = `duet-shell:new-thread:${tab}`;
  return (
    <div style={{ height: "100%", overflow: "auto", padding: "0 20px" }}>
      <div style={{ maxWidth: 780, margin: "clamp(28px, 20vh, 200px) auto 32px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <span style={{ fontSize: 19 }}>{intent.emoji}</span>
          <h2 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>{intent.name}</h2>
          <code style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{tab}</code>
        </div>
        <Draft key={`${draftKey} ${tab in kept}`} draftKey={draftKey} tab={tab} prompt={kept[tab]} />
      </div>
    </div>
  );
}

function Draft({ draftKey, tab, prompt }: { draftKey: string; tab: string; prompt?: string }) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const visible = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const [choice, setChoice] = useState(() => ({ name: chosenAgents.get(draftKey) ?? "" }));
  const [target, setTarget] = useState<AgentTarget>();
  const [error, setError] = useState("");
  const selection = useRef(choice);
  function choose(name: string) {
    const next = { name };
    selection.current = next;
    chosenAgents.set(draftKey, name);
    setError("");
    setTarget(undefined);
    setChoice(next);
  }
  useEffect(() => {
    if (!choice.name || choice.name === MANUAL) return;
    let live = true;
    rpc.call("prepareAgent", { name: choice.name, tab }).then(
      result => { if (live && selection.current === choice) setTarget(result); },
      err => { if (live && selection.current === choice) setError(String(err.message || err)); },
    );
    return () => { live = false; };
  }, [rpc, choice, tab]);
  const [focusRequest, refocus] = useReducer((value: number) => value + 1, 1);
  useLayoutEffect(() => {
    visible.current = true;
    const unregister = registerIntentDraft(tab, refocus);
    return () => {
      visible.current = false;
      unregister();
    };
  }, [tab]);

  async function submit(request: NewThreadRequest) {
    if (!choice.name) throw new Error("Choose an agent first.");
    if (choice.name !== MANUAL) {
      if (error) throw new Error(error);
      if (!target || selection.current !== choice) throw new Error("Wait for the agent to be ready.");
      if (request.projectId !== target.projectId || request.environment.type !== "reuse" ||
        request.environment.environmentId !== target.environmentId) {
        throw new Error("BB has not selected this agent's environment yet. Check your agent and retry.");
      }
      // The form may have been open for hours: deploy again right before the launch,
      // and enforce provider-specific requirements (such as Codex trust) now that providerId is known.
      const current = await rpc.call("prepareAgent", {
        name: choice.name,
        tab,
        providerId: request.providerId,
      }).catch((err: Error) => {
        if (selection.current === choice) {
          setTarget(undefined);
          setError(String(err.message || err));
        }
        throw err;
      });
      if (current.environmentId !== target.environmentId || current.projectId !== target.projectId)
        throw new Error("The agent's environment changed. Choose the agent again.");
    }
    // Recheck the displayed destination, never the server's last selected tab.
    const { intents, duetStatus } = await rpc.call("listIntents");
    if (duetStatus.state !== "ready") throw new Error(duetStatus.message);
    const destination = threadDestination(intents, tab);
    if (selection.current !== choice) throw new Error("Agent changed. Check your draft and send again.");
    return sdk.threads.spawn({ ...request, ...destination });
  }

  return (
    <div ref={container} data-duet-draft="">
      <style>{`
        [data-duet-draft] [data-new-thread-footer]:has(> [data-duet-agent]) > div:first-child:not([data-duet-agent]) { display: none; }
        [data-duet-draft] [data-duet-agent] { order: -1; }
        [data-duet-agent] select:hover { background: var(--muted) !important; border-radius: 6px; }
      `}</style>
      <NewThreadComposer
        defaultProjectId={target?.projectId}
        defaultEnvironment={target ? { type: "reuse", environmentId: target.environmentId } : undefined}
        draftKey={draftKey}
        initialPrompt={prompt}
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
          const { [tab]: _sent, ...rest } = unsent;
          unsent = rest;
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
      <AgentPicker container={container} tab={tab} name={choice.name} choose={choose}
        pending={!!choice.name && choice.name !== MANUAL && !target && !error} error={error} />
    </div>
  );
}
