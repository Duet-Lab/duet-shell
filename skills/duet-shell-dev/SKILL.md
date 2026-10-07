---
name: duet-shell-dev
description: Working rules of the duet-shell repository (Duet Shell, Electron). Load whenever the work touches this repository in any way — reading, discussion, design, code, tests, review, build, release, questions about how it is organized. Not for other repositories.
---

# Working rules of Duet Shell

One document for the human and the AI agent who change this repository. What Duet Shell is and why — in the [README](../../README.md); here, only how the work is done.

All code is written by AI agents working from the author's instructions; the human writes no code by hand. That makes this file the main instrument of quality: everything an agent must know about the repository is here or in the sections on the map below.

**State:** there is no code, no npm commands, no tests, and no CI yet. The stack and the commands below are a plan; never present a planned command or check as an existing one. Rules about the application's design and about tests will appear on the map together with the code they describe — not before.

## Principles

1. **Only on an explicit assignment.** A discussion, a question, or a proposal is not an assignment. Learning, discussion, and design do not turn into changes by themselves.
2. **Boundary and criterion before starting.** Before changing anything, name exactly what changes and how the result is checked. Do not touch someone else's unfinished work.
3. **Say precisely what was done; never say "done".** Distinguish who decided: a *requirement* — the human said so; a *proposal* — your option, waiting for the human's word; *accepted* — the human decided. And distinguish how far it went: *implemented* — written but not run; *verified* — run, and you name the command, the system, and the result; *not verified* — you name what was missing for the check. A green test proves exactly its own scenario.
4. **Pipeline before product.** A feature appears where there is already a way to check it.
5. **A platform without a check is not supported.** macOS, Windows, and Linux have equal standing.
6. **A type of check exists only with a working example.** A description of a type of check enters the rules together with an example that is green on Hello World and red on a deliberate break — not before.
7. **Public repository.** No personal paths, sessions, keys, third-party materials, or traces of private conversations — not in code, not in texts, not in commit messages.
8. **Git — only after reading [git.md](references/git.md).** Until that file has been read in the current session, any use of git is forbidden. There are no git rules here on purpose: they are all in the file, and you can't know them without opening it.

## Section map

- [git.md](references/git.md) — all work with git.

## Current milestone and stack

Milestone: the engineering pipeline on one minimal scenario — Hello World from main through preload/IPC to the renderer — with e2e, quick checks, artifact builds, and CI on three platforms. Product features do not start until the milestone is reached.

The stack is proposed and not confirmed by a run of our own; it's pinned when the scaffold is created and changes only by a separate decision:

- Node 22, npm with a lockfile, TypeScript;
- the latest stable Electron, electron-vite, electron-builder;
- Vitest for unit tests; Playwright for e2e on Electron, with WebdriverIO as the fallback if Playwright does not work on all three platforms;
- GitHub Actions with native runners for each platform.

Planned commands, not yet present in `package.json`: `npm ci`, `npm run dev`, `npm run verify` (typecheck, lint, format, unit), `npm run test:e2e`, `npm run build`.

## How an agent works

1. Determine the mode: learning, discussion, design, implementation, review, release.
2. Read the section you need from the map; tell accepted, proposed, and verified apart.
3. For implementation, set the boundary of the change and the criterion of the check.
4. Do only what was assigned. Record what was actually verified, in which environment, and what remains unknown.
5. Explain to the human the result and the engineering reason for each decision. Leave finished work in the working tree and show what is ready to commit.
