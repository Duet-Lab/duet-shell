import { deepEqual, equal, match, ok, rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { modelCatalog, ModelCheckError } from "./model-catalog.ts";

type Sdk = BbPluginApi["sdk"];
type Query = Parameters<Sdk["providers"]["models"]>[0] & {};
type Answer = {
  providers?: string[];
  models?: object[];
  selectedOnlyModels?: object[];
  modelLoadError?: { providerId: string; code: string; detail: string | null } | null;
};

const CATALOG = `
astra:
  provider: codex
  model: gpt-astra
sonnet:
  provider: claude-code
  model: claude-sonnet
`;

function model(id: string, efforts: string[], reasoningDiscovery = "known") {
  return {
    id,
    model: id,
    reasoningDiscovery,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: "" })),
  };
}

// What a healthy BB answers for the two providers of CATALOG.
function healthy({ providerId }: Query): Answer {
  return providerId === "codex"
    ? { models: [model("gpt-astra", ["low", "high", "persistent"]), model("gpt-sol", ["low"])] }
    : { models: [model("claude-sonnet", ["low", "medium"])] };
}

async function fixture(
  t: TestContext,
  catalog: string | null,
  answer: (query: Query) => Answer | Promise<Answer> = healthy,
  primaryHostId: string | null = "local",
) {
  const root = await mkdtemp(join(tmpdir(), "duet-models-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, "DuetConfig");
  const file = join(config, "models.yaml");
  const pointer = join(root, "pointer.json");
  await mkdir(config);
  await writeFile(pointer, JSON.stringify({ machine: "m", duetDataPath: root, duetConfigPath: config }));
  if (catalog !== null) await writeFile(file, catalog);
  const queries: Query[] = [];
  const sdk = {
    system: { config: async () => ({ primaryHostId }) },
    providers: {
      async models(query: Query) {
        queries.push(query);
        const reply = await answer(query);
        return {
          providers: (reply.providers ?? ["codex", "claude-code"]).map((id) => ({ id, available: true })),
          models: reply.models ?? [],
          selectedOnlyModels: reply.selectedOnlyModels ?? [],
          modelLoadError: reply.modelLoadError ?? null,
        };
      },
    },
  };
  return { ...modelCatalog(sdk as unknown as Sdk, pointer), file, queries };
}

function refusal(code: string, ...patterns: RegExp[]) {
  return (error: unknown) => {
    ok(error instanceof PluginCliError);
    equal(error.code, code);
    for (const pattern of patterns) match(`${error.message}\n${error.hint ?? ""}`, pattern);
    return true;
  };
}

test("resolve returns the exact provider, model and effort and asks BB about that model", async (t) => {
  const { resolve, queries } = await fixture(t, CATALOG);
  deepEqual(await resolve("astra", "persistent"), {
    providerId: "codex",
    model: "gpt-astra",
    reasoningLevel: "persistent",
  });
  deepEqual(
    queries.map(({ hostId, providerId, selectedModel }) => ({ hostId, providerId, selectedModel })),
    [{ hostId: "local", providerId: "codex", selectedModel: "gpt-astra" }],
  );
});

test("list returns every name in file order with its own effort levels", async (t) => {
  const { list } = await fixture(t, CATALOG);
  deepEqual(await list(), [
    { name: "astra", provider: "codex", model: "gpt-astra", efforts: ["low", "high", "persistent"] },
    { name: "sonnet", provider: "claude-code", model: "claude-sonnet", efforts: ["low", "medium"] },
  ]);
});

test("effort levels that BB learns only for the selected model are used", async (t) => {
  const answer = ({ selectedModel }: Query): Answer => ({
    models: [
      selectedModel === "gpt-astra"
        ? model("gpt-astra", ["low", "medium", "high", "xhigh"])
        : model("gpt-astra", [], "unknown"),
    ],
  });
  const { list, resolve } = await fixture(t, "astra: {provider: codex, model: gpt-astra}", answer);
  deepEqual(await list(), [{ name: "astra", provider: "codex", model: "gpt-astra", efforts: ["low", "medium", "high", "xhigh"] }]);
  equal((await resolve("astra", "xhigh")).reasoningLevel, "xhigh");
});

test("a model BB returns only because it was selected is accepted", async (t) => {
  const { resolve } = await fixture(t, CATALOG, () => ({
    models: [model("gpt-sol", ["low"])],
    selectedOnlyModels: [model("gpt-astra", ["high"])],
  }));
  equal((await resolve("astra", "high")).model, "gpt-astra");
});

test("an unsupported effort is refused with the levels of that model, never replaced", async (t) => {
  const { resolve } = await fixture(t, CATALOG);
  await rejects(resolve("astra", "medium"), refusal("unsupported_effort", /"astra" \(codex gpt-astra\)/, /"medium"/, /Supported efforts: low, high, persistent\./));
  await rejects(resolve("astra", "High"), refusal("unsupported_effort"));
});

test("an unknown name is refused before BB is asked", async (t) => {
  const { resolve, queries, file } = await fixture(t, CATALOG);
  await rejects(resolve("gpt-astra", "high"), refusal("unknown_model", /"gpt-astra"/, /astra, sonnet/, /bb duet models/));
  await rejects(resolve("Astra", "high"), refusal("unknown_model"));
  ok(file.endsWith("models.yaml"));
  equal(queries.length, 0);
});

test("list keeps unavailable models and says why", async (t) => {
  const answer = ({ providerId }: Query): Answer => {
    if (providerId === "codex") return { models: [model("gpt-sol", ["low"])] };
    if (providerId === "claude-code") {
      return { modelLoadError: { providerId, code: "auth_required", detail: "Run claude login" } };
    }
    if (providerId === "grok") return { providers: ["codex"] };
    if (providerId === "gemini") {
      return { providers: ["gemini"], modelLoadError: { providerId, code: "missing_executable", detail: null } };
    }
    return { providers: ["plain"], models: [model("plain-1", [])] };
  };
  const catalog = `${CATALOG}
grok: {provider: grok, model: grok-1}
gemini: {provider: gemini, model: gemini-1}
plain: {provider: plain, model: plain-1}
`;
  const { list, resolve } = await fixture(t, catalog, answer);
  deepEqual(await list(), [
    { name: "astra", provider: "codex", model: "gpt-astra", efforts: [], unavailable: `provider "codex" does not list model "gpt-astra" in BB's current catalog; if recently added, check again in a minute` },
    { name: "sonnet", provider: "claude-code", model: "claude-sonnet", efforts: [], unavailable: 'provider "claude-code" requires sign-in: Run claude login' },
    { name: "grok", provider: "grok", model: "grok-1", efforts: [], unavailable: 'BB lists no provider "grok" on this machine (not installed, or disabled)' },
    { name: "gemini", provider: "gemini", model: "gemini-1", efforts: [], unavailable: 'provider "gemini" is not installed on this machine' },
    { name: "plain", provider: "plain", model: "plain-1", efforts: [], unavailable: 'plain model "plain-1" has no effort levels to choose from' },
  ]);
  await rejects(resolve("astra", "low"), refusal("model_unavailable", /does not list model "gpt-astra"/, /No other model was substituted/));
  await rejects(resolve("sonnet", "low"), refusal("model_unavailable", /requires sign-in/));
  await rejects(resolve("plain", "medium"), refusal("model_unavailable", /no effort levels/));
});

test("a failed check returns the checked rows together with the error", async (t) => {
  const answer = ({ providerId }: Query): Answer => {
    if (providerId !== "codex") return healthy({ providerId });
    // BB answers a failed load with built-in fallback models: they prove nothing.
    return {
      models: [model("gpt-astra", ["low", "high"])],
      modelLoadError: { providerId, code: "timeout", detail: null },
    };
  };
  const { list, resolve } = await fixture(t, CATALOG, answer);
  await rejects(list(), (error) => {
    ok(error instanceof ModelCheckError);
    equal(error.code, "model_check_failed");
    deepEqual(error.models, [{ name: "sonnet", provider: "claude-code", model: "claude-sonnet", efforts: ["low", "medium"] }]);
    deepEqual(error.unchecked, [{ name: "astra", reason: 'loading codex models ended with "timeout"' }]);
    match(error.message, /"astra" \(loading codex models ended with "timeout"\)/);
    return true;
  });
  await rejects(resolve("astra", "high"), refusal("model_check_failed", /"astra"/, /nothing was substituted/));
  equal((await resolve("sonnet", "low")).providerId, "claude-code");
});

test("no answer from BB is a failed check, not an unavailable model", async (t) => {
  const thrown = await fixture(t, CATALOG, () => {
    throw new Error("Host not found");
  });
  await rejects(thrown.resolve("astra", "high"), refusal("model_check_failed", /Host not found/));
  await rejects(thrown.list(), (error) => {
    ok(error instanceof ModelCheckError);
    deepEqual(error.models, []);
    deepEqual(error.unchecked.map((row) => row.name), ["astra", "sonnet"]);
    return true;
  });

  const unknown = await fixture(t, CATALOG, () => ({ models: [model("gpt-astra", [], "unknown")] }));
  await rejects(unknown.resolve("astra", "medium"), refusal("model_check_failed", /could not determine which effort levels codex model "gpt-astra"/));
});

test("an aborted call is not reported as a failed check", async (t) => {
  const controller = new AbortController();
  const { list } = await fixture(t, CATALOG, () => {
    controller.abort();
    throw new DOMException("aborted", "AbortError");
  });
  await rejects(list(controller.signal), { name: "AbortError" });
});

test("models are checked on BB's primary machine or not at all", async (t) => {
  const { list, resolve, queries } = await fixture(t, CATALOG, healthy, null);
  await rejects(resolve("astra", "high"), refusal("machine_unavailable"));
  await rejects(list(), refusal("machine_unavailable"));
  equal(queries.length, 0);
});

test("a missing Duet pointer or catalog file is named", async (t) => {
  const { resolve, list, file, queries } = await fixture(t, null);
  await rejects(list(), refusal("model_catalog_missing", new RegExp(file.replace(/[\\.]/g, "\\$&"))));
  await rejects(resolve("astra", "high"), refusal("model_catalog_missing"));
  equal(queries.length, 0);

  const sdk = {} as Sdk;
  const pointer = join(file, "..", "no-pointer.json");
  await rejects(modelCatalog(sdk, pointer).list(), refusal("duet_unavailable", /no-pointer\.json/));
});

test("the catalog is read again on every call", async (t) => {
  const { resolve, file } = await fixture(t, CATALOG);
  await resolve("astra", "high");
  await writeFile(file, "sol: {provider: codex, model: gpt-sol}");
  await rejects(resolve("astra", "high"), refusal("unknown_model", /defines: sol\./));
  equal((await resolve("sol", "low")).model, "gpt-sol");
});

test("an invalid catalog names the file and the place, and BB is not asked", async (t) => {
  const cases: [catalog: string, ...patterns: RegExp[]][] = [
    ["astra:\n  provider: codex\n  model: a\nsonnet:\n  provider: x\n  model: y\nastra:\n  provider: codex\n  model: b\n", /line 7, column 1: this key is already defined above/],
    ["astra:\n  provider: codex\n  provider: other\n  model: a\n", /line 3, column 3: this key is already defined above/],
    ['5: {provider: codex, model: a}\n"5": {provider: codex, model: b}\n', /line 2, column 1: the name "5" is already defined above/],
    ["true: {provider: codex, model: a}\n'true': {provider: codex, model: b}\n", /line 2, column 1: the name "true" is already defined above/],
    ["astra:\n  provider: [codex\n", /line \d+, column \d+: /],
    ["", /mapping of short names/],
    ["# nothing yet\n", /mapping of short names/],
    ["- astra\n", /mapping of short names/],
    ["astra:\n  provider: codex\n", /line 1, column 1: "astra" needs a non-empty string "model"/],
    ["ok: {provider: codex, model: a}\nastra: gpt-astra\n", /line 2, column 1: "astra" needs a non-empty string "provider"/],
    ["astra: {provider: codex, model: 5.5}\n", /"astra" needs a non-empty string "model"/],
    ["astra: {provider: '', model: a}\n", /"astra" needs a non-empty string "provider"/],
    ["astra: {provider: codex, model: a, effort: high}\n", /unknown field "effort"/, /Effort is chosen per launch/],
    ["my model: {provider: codex, model: a}\n", /line 1, column 1: a model name must start with/],
    ["~: {provider: codex, model: a}\n", /a model name must start with/],
  ];
  for (const [catalog, ...patterns] of cases) {
    const { list, resolve, file, queries } = await fixture(t, catalog);
    const named = new RegExp(`Invalid model catalog ${file.replace(/[\\.]/g, "\\$&")}: `);
    await rejects(list(), refusal("model_catalog_invalid", named, ...patterns), catalog);
    await rejects(resolve("astra", "high"), refusal("model_catalog_invalid"), catalog);
    equal(queries.length, 0, catalog);
  }
});

test("a quoted or numeric name is the name as written", async (t) => {
  const { list } = await fixture(t, '5: {provider: codex, model: gpt-astra}\n"s.1": {provider: claude-code, model: claude-sonnet}\n');
  deepEqual((await list()).map((row) => row.name), ["5", "s.1"]);
});
