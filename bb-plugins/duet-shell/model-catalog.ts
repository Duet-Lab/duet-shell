import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import { getPointerPath, readDuetPointer } from "./duet-connection.ts";

type Sdk = BbPluginApi["sdk"];
type Entry = { name: string; provider: string; model: string };

export type CatalogModel = Entry & { efforts: string[]; unavailable?: string };
export type UncheckedModel = { name: string; reason: string };

// BB gave no answer for some names, so the result is incomplete. `models`
// holds the rows BB did answer for, in catalog order.
export class ModelCheckError extends PluginCliError {
  readonly models: CatalogModel[];
  readonly unchecked: UncheckedModel[];
  constructor(models: CatalogModel[], unchecked: UncheckedModel[]) {
    super(`Could not check ${unchecked.map((u) => `"${u.name}" (${u.reason})`).join("; ")}.`, {
      code: "model_check_failed",
      hint: "Nothing is known about these names, and nothing was substituted. Retry in a moment; if it keeps failing, inspect the provider with `bb provider models <provider>`.",
    });
    this.models = models;
    this.unchecked = unchecked;
  }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FORMAT = "<name>: {provider: <BB provider id>, model: <exact model id>}";

function text(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// A personal file maps each short name to one exact model of one provider.
// Read it on every call: the person edits it while the plugin keeps running.
async function readCatalog(pointerPath: string) {
  const pointer = readDuetPointer(pointerPath);
  if (!pointer) {
    throw new PluginCliError(`Duet is not configured: ${pointerPath} is missing or invalid.`, {
      code: "duet_unavailable",
      hint: "Install and start Duet Host. The model catalog is models.yaml in its DuetConfig folder.",
    });
  }
  const file = join(pointer.duetConfigPath, "models.yaml");
  const invalid = (problem: string) =>
    new PluginCliError(`Invalid model catalog ${file}: ${problem}.`, {
      code: "model_catalog_invalid",
      hint: `Ask the owner to correct their catalog. Do not edit it without approval. Each entry reads ${FORMAT}. Effort is chosen per launch, not in the file.`,
    });
  const source = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw invalid(`cannot read the file (${error.message})`);
    throw new PluginCliError(`Model catalog not found: ${file}`, {
      code: "model_catalog_missing",
      hint: `Ask the owner to supply the catalog. Do not create it without approval. Format: ${FORMAT}. \`bb provider list\` and \`bb provider models <provider>\` show the ids.`,
    });
  });

  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines, prettyErrors: false });
  const at = (node: unknown) => {
    const offset = (node as { range?: [number, number, number] } | null)?.range?.[0] ?? 0;
    const { line, col } = lines.linePos(offset);
    return `line ${line}, column ${col}`;
  };
  const [syntax] = doc.errors;
  if (syntax) {
    const what = syntax.code === "DUPLICATE_KEY" ? "this key is already defined above" : syntax.message;
    throw invalid(`${at({ range: syntax.pos })}: ${what}`);
  }
  const root = doc.contents;
  if (!isMap(root) || root.items.length === 0) {
    throw invalid("it must be a mapping of short names and define at least one");
  }
  const entries: Entry[] = [];
  for (const { key, value } of root.items) {
    // The name as written, so that `5` and "5" name the same model and `~` names none.
    const name = isScalar(key) ? (key.source ?? "") : "";
    if (!NAME.test(name)) {
      throw invalid(`${at(key)}: a model name must start with a letter or digit and contain only letters, digits, ".", "_" and "-"`);
    }
    // YAML tells `5` from "5", so the parser does not report this pair itself.
    if (entries.some((entry) => entry.name === name)) {
      throw invalid(`${at(key)}: the name "${name}" is already defined above`);
    }
    const fields = isMap(value) ? (value.toJS(doc) as Record<string, unknown>) : {};
    for (const field of ["provider", "model"] as const) {
      const id = fields[field];
      if (typeof id !== "string" || id.trim() === "") {
        throw invalid(`${at(key)}: "${name}" needs a non-empty string "${field}"`);
      }
    }
    const extra = Object.keys(fields).find((field) => field !== "provider" && field !== "model");
    if (extra !== undefined) {
      throw invalid(`${at(key)}: "${name}" has an unknown field "${extra}"; only provider and model are allowed`);
    }
    entries.push({ name, provider: fields.provider as string, model: fields.model as string });
  }
  return { file, entries };
}

// Same machine as the agent's environment (agent-target.ts).
async function targetHost(sdk: Sdk, signal?: AbortSignal) {
  const config = await sdk.system.config({ signal }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new PluginCliError(`Cannot read BB's configuration (${text(error)}).`, { code: "machine_unavailable" });
  });
  if (!config.primaryHostId) {
    throw new PluginCliError("BB's local machine is unavailable.", {
      code: "machine_unavailable",
      hint: "Models are checked on BB's primary machine. Make sure it is connected, then retry.",
    });
  }
  return config.primaryHostId;
}

// Load errors that are a state of the provider, not a failed attempt to ask it.
const PROVIDER_STATE: Record<string, string> = {
  provider_unavailable: "is unavailable in BB",
  auth_required: "requires sign-in",
  missing_executable: "is not installed on this machine",
};

type Verdict =
  | { state: "available"; efforts: string[] }
  // BB's answer rules out launching this name as the catalog asks.
  | { state: "unavailable"; reason: string }
  // BB gave no answer: the name is neither confirmed nor ruled out.
  | { state: "unchecked"; reason: string };

async function check(sdk: Sdk, hostId: string, entry: Entry, signal?: AbortSignal): Promise<Verdict> {
  const { provider, model } = entry;
  // Some providers reveal a model's effort levels only once it is selected.
  const answer = await sdk.providers
    .models({ hostId, providerId: provider, selectedModel: model, signal })
    .catch((error: unknown) => {
      if (signal?.aborted) throw error;
      return text(error);
    });
  if (typeof answer === "string") {
    return { state: "unchecked", reason: `BB could not load ${provider} models: ${answer}` };
  }
  if (!answer.providers.some((info) => info.id === provider)) {
    return { state: "unavailable", reason: `BB lists no provider "${provider}" on this machine (not installed, or disabled)` };
  }
  const failure = answer.modelLoadError;
  if (failure) {
    // With a load error BB returns built-in fallback models, not the provider's answer.
    const detail = failure.detail ? `: ${failure.detail}` : "";
    const state = PROVIDER_STATE[failure.code];
    return state
      ? { state: "unavailable", reason: `provider "${provider}" ${state}${detail}` }
      : { state: "unchecked", reason: `loading ${provider} models ended with "${failure.code}"${detail}` };
  }
  // BB accepts a model the provider returns only because it was selected.
  const found = [...answer.models, ...answer.selectedOnlyModels].find((row) => row.model === model);
  if (!found) {
    return { state: "unavailable", reason: `provider "${provider}" does not list model "${model}" in BB's current catalog; if recently added, check again in a minute` };
  }
  if (found.reasoningDiscovery !== "known") {
    return { state: "unchecked", reason: `BB could not determine which effort levels ${provider} model "${model}" accepts` };
  }
  const efforts = found.supportedReasoningEfforts.map((effort) => effort.reasoningEffort);
  return efforts.length
    ? { state: "available", efforts }
    : { state: "unavailable", reason: `${provider} model "${model}" has no effort levels to choose from` };
}

export function modelCatalog(sdk: Sdk, pointerPath?: string) {
  const catalog = () => readCatalog(pointerPath ?? getPointerPath());
  return {
    // Every name of the catalog with BB's answer for it. Throws ModelCheckError,
    // carrying the rows that were checked, when the answer is incomplete.
    async list(signal?: AbortSignal): Promise<CatalogModel[]> {
      const { entries } = await catalog();
      const hostId = await targetHost(sdk, signal);
      const verdicts = await Promise.all(entries.map((entry) => check(sdk, hostId, entry, signal)));
      const models: CatalogModel[] = [];
      const unchecked: UncheckedModel[] = [];
      verdicts.forEach((verdict, index) => {
        const entry = entries[index];
        if (verdict.state === "unchecked") unchecked.push({ name: entry.name, reason: verdict.reason });
        else if (verdict.state === "available") models.push({ ...entry, efforts: verdict.efforts });
        else models.push({ ...entry, efforts: [], unavailable: verdict.reason });
      });
      if (unchecked.length) throw new ModelCheckError(models, unchecked);
      return models;
    },

    // The exact provider, model and effort to hand to BB, or a refusal.
    // Never a similar model, another version or the nearest effort.
    async resolve(name: string, effort: string, signal?: AbortSignal) {
      const { file, entries } = await catalog();
      const entry = entries.find((candidate) => candidate.name === name);
      if (!entry) {
        throw new PluginCliError(`Unknown model name "${name}".`, {
          code: "unknown_model",
          hint: `${file} defines: ${entries.map((candidate) => candidate.name).join(", ")}. Run \`bb duet models\` to see their effort levels.`,
        });
      }
      const verdict = await check(sdk, await targetHost(sdk, signal), entry, signal);
      if (verdict.state === "unchecked") throw new ModelCheckError([], [{ name, reason: verdict.reason }]);
      if (verdict.state === "unavailable") {
        throw new PluginCliError(`Model "${name}" is unavailable: ${verdict.reason}.`, {
          code: "model_unavailable",
          hint: `Ask the owner to check the provider or "${name}" in ${file}. Do not edit it without approval. No other model was substituted.`,
        });
      }
      if (!verdict.efforts.includes(effort)) {
        throw new PluginCliError(`Model "${name}" (${entry.provider} ${entry.model}) does not support effort "${effort}".`, {
          code: "unsupported_effort",
          hint: `Supported efforts: ${verdict.efforts.join(", ")}. No other level was substituted.`,
        });
      }
      return { providerId: entry.provider, model: entry.model, reasoningLevel: effort };
    },
  };
}
