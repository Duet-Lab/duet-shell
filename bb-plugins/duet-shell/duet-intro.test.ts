import { equal, match } from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BB_DUET_SHELL_NOTE,
  BUNDLED_DUET_INTRO,
  composeBbDuetInstructions,
  isDuetAgentProjectPath,
  loadDuetDataPath,
  loadDuetIntro,
} from "./duet-intro.ts";

const here = dirname(fileURLToPath(import.meta.url));

test("bundled Duet Intro matches skills/duet-intro/SKILL.md and live duet guide intro", async () => {
  const skillPath = join(here, "..", "..", "skills", "duet-intro", "SKILL.md");
  const skillText = await readFile(skillPath, "utf-8");
  equal(
    skillText.includes(BUNDLED_DUET_INTRO),
    true,
    "skills/duet-intro/SKILL.md must embed the exact BUNDLED_DUET_INTRO text",
  );
  match(skillText, /## Current Workspace[\s\S]*duet orient/);

  const live = loadDuetIntro();
  equal(live, BUNDLED_DUET_INTRO);
});

test("loadDuetIntro falls back cleanly when duet binary is unavailable", () => {
  const fallback = loadDuetIntro(["/nonexistent/duet-binary-for-test"]);
  equal(fallback, BUNDLED_DUET_INTRO);
  const full = composeBbDuetInstructions(fallback);
  equal(full, `${BUNDLED_DUET_INTRO}\n\n${BB_DUET_SHELL_NOTE}`);
});

test("isDuetAgentProjectPath matches only Duet agent and tab environments", () => {
  const data = "/tmp/fake-duet-data";
  equal(isDuetAgentProjectPath("/tmp/fake-duet-data/agents/Genesis", data), true);
  equal(isDuetAgentProjectPath("/tmp/fake-duet-data/workspaces/bb/DUE/DUE122/Genesis", data), true);
  equal(isDuetAgentProjectPath("/tmp/fake-duet-data/repos/Duet.git", data), false);
  equal(isDuetAgentProjectPath("/Users/someone/code/other-project", data), false);
  equal(isDuetAgentProjectPath("/tmp/fake-duet-data/agents", data), false);
  equal(isDuetAgentProjectPath("/tmp/fake-duet-data/agents/Genesis", null), false);
});

test("loadDuetDataPath falls back to ~/.org.ve68.duet via readDuetPointer when CLI is missing", async () => {
  const fakeHome = await mkdtemp(join(tmpdir(), "duet-intro-home-"));
  try {
    const customData = join(fakeHome, "CustomDuetData");
    await writeFile(
      join(fakeHome, ".org.ve68.duet"),
      JSON.stringify({
        machine: "mac",
        duetDataPath: customData,
        duetConfigPath: join(fakeHome, "cfg"),
      }),
      "utf-8",
    );
    const resolved = loadDuetDataPath(["/nonexistent/duet-bin"], fakeHome, {});
    equal(resolved, customData);
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
  }
});
