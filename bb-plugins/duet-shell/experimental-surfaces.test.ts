import { deepStrictEqual } from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

// Audited inventory of every `experimental_*` BB Plugin SDK identifier used
// across `duet-shell` and `duet-providers`. Update the BB upgrade checklist
// whenever an identifier is added or removed here.
const AUDITED_EXPERIMENTAL_SURFACES = [
  "experimental_FilePreview",
  "experimental_Icon",
  "experimental_NewThreadComposer",
  "experimental_PluginRpcRefusal",
  "experimental_ProviderIcon",
  "experimental_ShortcutHint",
  "experimental_SourceCode",
  "experimental_VoiceInputTextarea",
  "experimental_acpProviderBridge",
  "experimental_appOverlay",
  "experimental_bridgeOptions",
  "experimental_client",
  "experimental_create",
  "experimental_defineHostEntry",
  "experimental_hideFromNavigation",
  "experimental_hostId",
  "experimental_lineRange",
  "experimental_listPluginMetadata",
  "experimental_openFilePreview",
  "experimental_pluginPanel",
  "experimental_providerBridge",
  "experimental_registerAcpDialect",
  "experimental_retryable",
  "experimental_showErrorToast",
  "experimental_sidebar",
  "experimental_spawnPortableOutputProcess",
  "experimental_useActiveComposer",
  "experimental_useCommandShortcut",
  "experimental_usePageTitle",
  "experimental_useProviders",
  "experimental_useSidebarThreads",
];

async function collectExperimentalIdentifiers(pluginDir: string): Promise<string[]> {
  const entries = await readdir(pluginDir, { withFileTypes: true });
  const found = new Set<string>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(?:ts|tsx)$/.test(entry.name) || entry.name.endsWith(".test.ts")) continue;
    const source = await readFile(join(pluginDir, entry.name), "utf8");
    for (const match of source.matchAll(/\bexperimental_[A-Za-z0-9_]+\b/g)) {
      found.add(match[0]);
    }
  }
  return [...found];
}

test("experimental_* BB SDK surface usage matches the audited upgrade checklist", async () => {
  const pluginsRoot = join(import.meta.dirname, "..");
  const [shellTokens, providerTokens] = await Promise.all([
    collectExperimentalIdentifiers(join(pluginsRoot, "duet-shell")),
    collectExperimentalIdentifiers(join(pluginsRoot, "duet-providers")),
  ]);
  const actual = [...new Set([...shellTokens, ...providerTokens])].sort();
  deepStrictEqual(actual, AUDITED_EXPERIMENTAL_SURFACES);
});
