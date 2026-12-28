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
import { AgentShelf, MANUAL, type Offer } from "./agent-shelf";
import type { rpcContract } from "./server";

// Window-local, just like the restored page. Agent changes never key the editor.
const chosenAgents = new Map<string, string>();

// The model and the access mode belong to the person, not to the agent: the form starts
// from the last thread sent through it on this client, whichever agent that was.
const MODEL_KEY = "duet-shell:new-thread-model:v2";
type ModelChoice = Pick<NewThreadRequest, "providerId" | "model" | "reasoningLevel" | "permissionMode">;

function readModel(): ModelChoice | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(MODEL_KEY) ?? "null");
    return value && typeof value.providerId === "string" && typeof value.model === "string" &&
      typeof value.reasoningLevel === "string" && typeof value.permissionMode === "string" ? value : null;
  } catch {
    return null;
  }
}

function keepModel({ providerId, model, reasoningLevel, permissionMode }: NewThreadRequest) {
  try {
    window.localStorage.setItem(MODEL_KEY, JSON.stringify({ providerId, model, reasoningLevel, permissionMode }));
  } catch {
    // A full or blocked storage only costs the next form its seed.
  }
}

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
        <Draft key={`${draftKey} ${tab in kept}`} draftKey={draftKey} tab={tab} color={intent.color} prompt={kept[tab]} />
      </div>
    </div>
  );
}

function Draft({ draftKey, tab, color, prompt }: { draftKey: string; tab: string; color: string | null; prompt?: string }) {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const visible = useRef(false);
  // A choice restored from this window is a candidate until the list confirms it.
  const [choice, setChoice] = useState(() => ({ name: chosenAgents.get(draftKey) ?? "" }));
  const [model] = useState(readModel);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selection = useRef(choice);
  function select(name: string) {
    const next = { name };
    selection.current = next;
    chosenAgents.set(draftKey, name);
    setError("");
    setNotice("");
    setChoice(next);
  }
  // A click only chooses. The agent is deployed when the thread is sent, and only that one.
  function choose(name: string) {
    if (name !== selection.current.name) select(name);
  }

  const [offer, setOffer] = useState<Offer>({ state: "loading" });
  const [listRequest, reloadList] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    let live = true;
    setOffer({ state: "loading" });
    rpc.call("listAgents", { tab }).then(
      agents => { if (live) setOffer({ state: "ready", agents }); },
      err => { if (live) setOffer({ state: "error", message: String(err?.message || err || "Cannot load Duet agents.") }); },
    );
    return () => { live = false; };
  }, [rpc, tab, listRequest]);
  const offered = (name: string) => offer.state === "ready" && offer.agents.some(a => a.name === name);
  useEffect(() => {
    if (offer.state !== "ready" || !choice.name || choice.name === MANUAL || offered(choice.name)) return;
    // The project no longer offers it here: never deploy it behind the person's back.
    const gone = choice.name;
    select("");
    setNotice(`${gone} was chosen before, but this ticket no longer offers it. Choose an agent.`);
  }, [offer, choice]);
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
    let launch = request;
    if (choice.name !== MANUAL) {
      if (!offered(choice.name)) throw new Error("Wait for the list of agents.");
      // Only now, and only for the agent the thread starts with: deploy it, make its BB project
      // and environment, and require Codex trust when Codex runs it. The thread starts in the
      // agent's environment, whatever BB's hidden pickers hold.
      setError("");
      const target = await rpc.call("prepareAgent", {
        name: choice.name,
        tab,
        providerId: request.providerId,
      }).catch((err: Error) => {
        if (selection.current === choice) setError(String(err.message || err));
        throw err;
      });
      launch = {
        ...request,
        projectId: target.projectId,
        environment: { type: "reuse", environmentId: target.environmentId },
        // BB keeps only the values marked as the person's choice and takes the rest from the
        // project's defaults; the project is the agent's now, not the form's. What the form
        // shows is what the person sends, so every shown value counts as chosen.
        executionInputSources: {
          ...request.executionInputSources,
          providerId: "explicit",
          model: "explicit",
          reasoningLevel: "explicit",
          permissionMode: "explicit",
          ...(request.serviceTier === undefined ? {} : { serviceTier: "explicit" }),
        },
      };
    }
    // Recheck the displayed destination, never the server's last selected tab.
    const { intents, duetStatus } = await rpc.call("listIntents");
    if (duetStatus.state !== "ready") throw new Error(duetStatus.message);
    const destination = threadDestination(intents, tab);
    if (selection.current !== choice) throw new Error("Agent changed. Check your draft and send again.");
    return sdk.threads.spawn({ ...launch, ...destination });
  }

  return (
    <div data-duet-draft="" data-duet-manual={choice.name === MANUAL ? "" : undefined}>
      {/* The agent decides the project and environment; BB's pickers return only with "BB controls". */}
      <style>{`
        [data-duet-draft]:not([data-duet-manual]) [data-new-thread-footer] > div:first-child { display: none; }
      `}</style>
      <NewThreadComposer
        defaultProviderId={model?.providerId}
        defaultModel={model?.model}
        defaultReasoningLevel={model?.reasoningLevel}
        defaultPermissionMode={model?.permissionMode}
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
          keepModel(request);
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
      <AgentShelf tab={tab} color={color} offer={offer} reloadList={reloadList} name={choice.name} choose={choose}
        notice={notice} error={error} />
    </div>
  );
}
