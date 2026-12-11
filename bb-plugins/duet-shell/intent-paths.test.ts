import { equal, rejects, throws } from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createIntentRootResolver,
  parseResolvedPath,
  resolveProjectEntry,
} from "./intent-paths.ts";

test("retains spaces in the directory that Duet resolves", () => {
  const path = "/tmp/Dropbox/My Workspace";
  equal(
    parseResolvedPath("@My Workspace", `### @My Workspace\n\n\`${path}\`\n`),
    path,
  );
  throws(
    () => parseResolvedPath("@Missing", "### @Missing\n\nError: Unknown workspace"),
    /Unknown workspace/,
  );
});

test("absolute and relative project paths do not require Duet", async () => {
  const resolveRoot = createIntentRootResolver("/tmp/intents");
  equal(await resolveRoot("/tmp/Other Workspace"), "/tmp/Other Workspace");
  equal(await resolveRoot("../Project Files"), "/tmp/Project Files");
});

test("file requests stay inside the intent root, including through symlinks", async () => {
  const temp = await mkdtemp(join(tmpdir(), "duet-shell-"));
  try {
    const root = join(temp, "project");
    await mkdir(root);
    await writeFile(join(root, "INDEX.md"), "project");
    await writeFile(join(temp, "outside.txt"), "outside");
    await symlink("../outside.txt", join(root, "outside.txt"));
    equal((await resolveProjectEntry(root, "")).normalizedRelPath, "");
    equal((await resolveProjectEntry(root, "INDEX.md")).normalizedRelPath, "INDEX.md");
    await rejects(resolveProjectEntry(root, join(root, "INDEX.md")), /project-relative/);
    await rejects(resolveProjectEntry(root, "../outside.txt"), /escapes/);
    await rejects(resolveProjectEntry(root, "outside.txt"), /escapes/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
