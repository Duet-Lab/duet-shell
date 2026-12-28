// The thread a search runs in. The plugin's server starts it from this file, next to its bundle,
// and ends it to stop the search. Results go back in batches, a few times a second.

import { parentPort, workerData } from "node:worker_threads";
import { searchRoots, type SearchEvent, type SearchQuery, type SearchRoot } from "./search-engine.ts";

export type WorkerMessage =
  | { type: "events"; events: SearchEvent[] }
  | { type: "done"; result: Awaited<ReturnType<typeof searchRoots>> };

const { roots, query } = workerData as { roots: SearchRoot[]; query: SearchQuery };
const port = parentPort!;
let batch: SearchEvent[] = [];
let sentAt = Date.now();
const flush = () => {
  if (batch.length) port.postMessage({ type: "events", events: batch } satisfies WorkerMessage);
  batch = [];
  sentAt = Date.now();
};

const result = await searchRoots(roots, query, (event) => {
  batch.push(event);
  if (Date.now() - sentAt > 150 || batch.length >= 200) flush();
}, () => false);
flush();
port.postMessage({ type: "done", result } satisfies WorkerMessage);
