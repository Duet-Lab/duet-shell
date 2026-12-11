import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KNOWN_PLUGINS = ["duet-providers", "duet-shell"];

function parseTargets(argv) {
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "all")) {
    return KNOWN_PLUGINS;
  }
  for (const id of argv) {
    if (!KNOWN_PLUGINS.includes(id)) {
      throw new Error(
        `Unknown plugin "${id}". Expected one of: ${KNOWN_PLUGINS.join(", ")}, all.`,
      );
    }
  }
  return [...new Set(argv)];
}

function listInstalledPlugins() {
  const raw = execFileSync("bb", ["plugin", "list", "--json"], {
    encoding: "utf8",
  });
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.plugins)) {
    throw new Error("Unexpected output from `bb plugin list --json`.");
  }
  return new Map(parsed.plugins.map((plugin) => [plugin.id, plugin]));
}

function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

const targets = parseTargets(process.argv.slice(2));

for (const id of targets) {
  const pluginDir = join(REPO_ROOT, "bb-plugins", id);
  console.log(`==> Verifying ${id} (typecheck, tests, build)...`);
  execFileSync("npm", ["--prefix", pluginDir, "run", "verify"], {
    stdio: "inherit",
  });
}

const before = listInstalledPlugins();
for (const id of targets) {
  const pluginDir = join(REPO_ROOT, "bb-plugins", id);
  const installed = before.get(id);
  if (!installed) {
    throw new Error(
      `Plugin "${id}" is not installed in BB yet. Install it first with:\n  bb plugin install "path:${pluginDir}"`,
    );
  }
  const expectedRoot = safeRealpath(pluginDir);
  const actualRoot = installed.rootDir ? safeRealpath(installed.rootDir) : "(none)";
  if (actualRoot !== expectedRoot) {
    throw new Error(
      `Plugin "${id}" in BB is installed from ${actualRoot}, not this checkout (${expectedRoot}).`,
    );
  }
}

for (const id of targets) {
  console.log(`==> Reloading ${id} in BB...`);
  execFileSync("bb", ["plugin", "reload", id], { stdio: "inherit" });
}

const after = listInstalledPlugins();
for (const id of targets) {
  const installed = after.get(id);
  if (!installed || installed.status !== "running") {
    const status = installed ? installed.status : "missing";
    const detail = installed?.statusDetail ? ` (${installed.statusDetail})` : "";
    throw new Error(
      `Plugin "${id}" is ${status}${detail} after reload. Check \`bb plugin logs ${id}\`.`,
    );
  }
  console.log(`OK: ${id} is running from ${installed.rootDir}`);
}
