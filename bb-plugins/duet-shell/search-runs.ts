// The searches running for this BB server's windows. Each run is a worker thread with an ID of
// its own, distinct from the page's: a window reads it in portions and late portions of an
// earlier run can't leak into a later one.

import { randomBytes } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { SearchEvent, SearchQuery, SearchRoot, SearchTotals, Skipped } from "./search-engine.ts";
import type { WorkerMessage } from "./search-worker.ts";

export type RunState = "running" | "done" | "stopped" | "failed";

export interface RunPortion {
  events: SearchEvent[];
  /** Where the next portion starts. */
  cursor: number;
  state: RunState;
  totals: SearchTotals | null;
  /** False when the search was stopped or reached the limit of matches: what is listed isn't all there is. */
  complete: boolean;
  limit: boolean;
  error: string | null;
}

interface Run {
  worker: Worker | null;
  /** Called once the run is no longer running. */
  settled: Array<() => void>;
  events: SearchEvent[];
  state: RunState;
  totals: SearchTotals | null;
  complete: boolean;
  limit: boolean;
  error: string | null;
  touched: number;
}

/** A run nobody has read for this long is dropped with what it found. */
const IDLE_MS = 15 * 60 * 1000;

export function createSearchRuns(workerFile: URL) {
  const runs = new Map<string, Run>();

  const sweep = () => {
    const now = Date.now();
    for (const [id, run] of runs) {
      if (now - run.touched < IDLE_MS) continue;
      void run.worker?.terminate();
      runs.delete(id);
    }
  };
  const timer = setInterval(sweep, 60_000);
  timer.unref?.();

  const api = {
    /** Start a search. `unresolved` are the places that are not on this machine: they are reported as left out. */
    start(roots: SearchRoot[], query: SearchQuery, unresolved: Skipped[]): string {
      const id = `run_${randomBytes(8).toString("hex")}`;
      const run: Run = {
        worker: null, settled: [], events: unresolved.map((entry) => ({ type: "skipped" as const, entry })), state: "running",
        totals: null, complete: false, limit: false, error: null, touched: Date.now(),
      };
      runs.set(id, run);
      const settle = () => { for (const done of run.settled.splice(0)) done(); };
      const worker = new Worker(workerFile, { workerData: { roots, query } });
      run.worker = worker;
      worker.on("message", (message: WorkerMessage) => {
        if (message.type === "events") { run.events.push(...message.events); return; }
        const { result } = message;
        if ("error" in result) {
          run.state = "failed";
          run.error = result.error;
        } else {
          run.state = "done";
          run.totals = result.totals;
          for (const entry of unresolved) run.totals.skipped[entry.reason] = (run.totals.skipped[entry.reason] ?? 0) + 1;
          run.complete = result.complete && !result.limit;
          run.limit = result.limit;
        }
        run.worker = null;
        void worker.terminate();
        settle();
      });
      worker.on("error", (error) => {
        if (run.state !== "running") return;
        run.state = "failed";
        run.error = error.message;
        run.worker = null;
        settle();
      });
      worker.on("exit", () => {
        if (run.state === "running") { run.state = "failed"; run.error = "The search stopped unexpectedly."; }
        run.worker = null;
        settle();
      });
      return id;
    },
    poll(id: string, cursor: number): RunPortion | null {
      const run = runs.get(id);
      if (!run) return null;
      run.touched = Date.now();
      const from = Math.max(0, Math.min(cursor, run.events.length));
      return {
        events: run.events.slice(from), cursor: run.events.length, state: run.state, totals: run.totals,
        complete: run.complete, limit: run.limit, error: run.error,
      };
    },
    stop(id: string): void {
      const run = runs.get(id);
      if (!run || run.state !== "running") return;
      run.state = "stopped";
      void run.worker?.terminate();
      run.worker = null;
      for (const done of run.settled.splice(0)) done();
    },
    /** Everything the run found once it is over. Aborting the signal stops this very run. */
    async wait(id: string, signal?: AbortSignal): Promise<RunPortion> {
      const run = runs.get(id);
      if (!run) throw new Error("The search is gone.");
      if (run.state === "running") {
        await new Promise<void>((resolve) => {
          const abort = () => api.stop(id);
          run.settled.push(() => { signal?.removeEventListener("abort", abort); resolve(); });
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        });
      }
      return api.poll(id, 0)!;
    },
    dispose(): void {
      clearInterval(timer);
      for (const run of runs.values()) void run.worker?.terminate();
      runs.clear();
    },
  };
  return api;
}
