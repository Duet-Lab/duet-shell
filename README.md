# Duet Shell

Part of Duet, a human–AI operating environment (since 2025). See [Duet](https://github.com/Duet-Lab/duet).

Experimental plugins for [BB](https://getbb.app) exploring Duet's workspace and intent-tab model inside an existing agentic IDE (`bb-plugins/`). MIT.

**Status: early pre-alpha, no guarantees.** Duet Shell is an experiment, not a product: one of several paths toward a Duet that people besides its author can use, and a testbed for interface ideas that are still changing shape. Right now it is built for the author's own daily setup and is undergoing active rework — started as a standalone Electron plan and now pivoting to BB plugins. Anything here can break, move, or be thrown away without notice, and there are no stability or support commitments. The project moves in bursts: a pause of several months is normal, not a sign that it's been abandoned.

## Why

At its core, Duet is a way of organizing your pursuits. It's built around the metaphor of an enterprise: your pursuits as a set of businesses, each run like a small company, with a mission, projects, and processes of its own. Everything else grows from that; if the metaphor doesn't click, Duet won't work for you.

In Duet, a pursuit is a folder of plain files you own: what it's for, what it holds, where it stands. That folder is also what an AI works from — the context it needs, in your files rather than in a chat history. Duet Shell is the interface layer for working this way, usually in a duet with an AI.

Duet's philosophy is still taking shape; a manifesto is in the works and will be published separately.

## How it's built

All code in this repository is written by AI agents working from the author's instructions. The author writes no code by hand: intent, review, and decisions stay with the author — zero-coding. That's not a constraint — it's the experiment: how far can you get when the human only directs?

## Contributing

This repository is public so you can follow it, not so you can contribute code: outside contributions aren't accepted at this time, so pull requests are closed to everyone but the author. If you're curious where this goes, watch or star it.

What the author is open to right now is conversation: about the idea, the philosophy, and the design of an environment like this. That happens in [Discussions](https://github.com/Duet-Lab/duet-shell/discussions).

---

The code is [MIT](LICENSE)-licensed. For the Duet and Duet Shell names and the logo, see [TRADEMARK.md](TRADEMARK.md).
