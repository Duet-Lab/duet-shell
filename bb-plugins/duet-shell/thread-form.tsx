import { useEffect, useReducer, useRef, useState } from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_showErrorToast as showErrorToast,
  useRpc,
  type NewThreadRequest,
} from "@get-bb/plugin-sdk/app";
import { AgentShelf, MANUAL, type Offer } from "./agent-shelf";
import type { AgentSource } from "./agent-target";
import type { StartRequest } from "./first-thread";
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

export const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Start the thread. Rejects with what the person has to know before sending the same words again. */
export async function startThread(rpc: ReturnType<typeof useRpc<typeof rpcContract>>, request: StartRequest): Promise<string> {
  // An answer that is lost on the way says nothing about the thread.
  const answer = await rpc.call("startThread", request).catch((error: unknown) => ({ error: reasonOf(error), unconfirmed: true }));
  if ("threadId" in answer) return answer.threadId;
  throw new Error(answer.unconfirmed
    ? `${answer.error}\nThe thread may have started all the same. Check the threads of ${request.tab} before you send this again.` : answer.error);
}

/**
 * The form of a new thread: BB's composer over the shelf of agents. The agents are those of a
 * ticket, or those a new ticket of a project will have.
 *
 * `send` settles when the thread is known to have started. If it rejects, BB puts the draft back
 * under its key, attachments included, even when this form is no longer on screen.
 */
export function ThreadForm({ source, draftKey, color, agent, preferred, manual = false, failure = "", focusRequest, send }: {
  source: AgentSource;
  draftKey: string;
  color: string | null;
  /** The agent chosen for this draft before, in another form or before a reload. */
  agent?: string;
  /** The agent chosen at first, if the shelf has it. */
  preferred?: string;
  /** Whether the person may take BB's own project and environment instead of an agent. */
  manual?: boolean;
  /** Why the draft came back from a launch that this form didn't start. */
  failure?: string;
  focusRequest?: number;
  send: (request: NewThreadRequest, agent: string) => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  // A choice restored from this window is a candidate until the list confirms it.
  const [choice, setChoice] = useState(() => ({ name: chosenAgents.get(draftKey) ?? agent ?? "" }));
  const [model] = useState(readModel);
  const [error, setError] = useState(failure);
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
  const place = "tab" in source ? source.tab : source.project;
  const ofTicket = "tab" in source;
  useEffect(() => {
    let live = true;
    setOffer({ state: "loading" });
    rpc.call("listAgents", ofTicket ? { tab: place } : { project: place }).then(
      agents => { if (live) setOffer({ state: "ready", agents }); },
      err => { if (live) setOffer({ state: "error", message: String(err?.message || err || "Cannot load Duet agents.") }); },
    );
    return () => { live = false; };
  }, [rpc, ofTicket, place, listRequest]);
  const offered = (name: string) => offer.state === "ready" && offer.agents.some(a => a.name === name);
  useEffect(() => {
    if (offer.state !== "ready" || choice.name === MANUAL || offered(choice.name)) return;
    if (!choice.name) {
      if (preferred && !chosenAgents.has(draftKey) && offered(preferred)) select(preferred);
      return;
    }
    // The project no longer offers it here: never deploy it behind the person's back.
    const gone = choice.name;
    select("");
    setNotice(`${gone} was chosen before, but ${ofTicket ? "this ticket" : place} no longer offers it. Choose an agent.`);
  }, [offer, choice]);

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
        layout="document"
        focusRequest={focusRequest}
        onSubmit={async (request) => {
          setError("");
          try {
            if (!choice.name) throw new Error("Choose an agent first.");
            if (choice.name !== MANUAL && !offered(choice.name)) throw new Error("Wait for the list of agents.");
            await send(request, choice.name);
          } catch (error) {
            if (selection.current === choice) setError(reasonOf(error));
            showErrorToast({ error, fallbackMessage: "Could not start the thread." });
            throw error;
          }
          keepModel(request);
        }}
      />
      <AgentShelf source={source} color={color} offer={offer} reloadList={reloadList} name={choice.name} choose={choose}
        manual={manual} notice={notice} error={error} />
    </div>
  );
}
