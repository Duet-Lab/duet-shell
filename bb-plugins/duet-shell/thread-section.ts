export interface ThreadRow {
  id: string;
  sectionId: string | null;
  parentThreadId: string | null;
  sourceThreadId?: string | null;
  visibility?: string | null;
  originKind?: string | null;
  originPluginId?: string | null;
}

function isHiddenForkDerivative(row: ThreadRow): boolean {
  return (
    row.visibility === "hidden" ||
    (row.originKind === "fork" && row.originPluginId === "side-chat")
  );
}

// The BB section a thread belongs to:
// 1. A thread's own sectionId always wins.
// 2. An unsectioned child inherits from parentThreadId.
// 3. An unsectioned fork inherits from sourceThreadId when it is a hidden fork
//    (such as BB's side-chat, where BB never copies sectionId) OR when its
//    source has no own sectionId (e.g. a visible fork of an unsectioned child).
//    A visible fork whose source has a section and whose own sectionId is null
//    was detached by hand and belongs to Classic BB.
export async function resolveThreadSection(
  start: ThreadRow,
  loadThread: (threadId: string) => Promise<ThreadRow | null>,
): Promise<string | null> {
  const visited = new Set<string>();
  let current: ThreadRow | null = start;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.sectionId !== null) return current.sectionId;
    if (current.parentThreadId) {
      current = await loadThread(current.parentThreadId);
      continue;
    }
    if (current.sourceThreadId) {
      if (isHiddenForkDerivative(current)) {
        current = await loadThread(current.sourceThreadId);
        continue;
      }
      if (current.originKind === "fork") {
        const source = await loadThread(current.sourceThreadId);
        if (source && source.sectionId === null) {
          current = source;
          continue;
        }
      }
    }
    return null;
  }
  return null;
}

/** The section of a thread, asking BB for its parent or source when it has none of its own. */
export function loadThreadSection(
  threads: { get(args: { threadId: string; signal?: AbortSignal }): Promise<ThreadRow> },
  thread: ThreadRow,
  signal?: AbortSignal,
): Promise<string | null> {
  return resolveThreadSection(thread, async (id) => {
    if (id === thread.id) return thread;
    return threads.get({ threadId: id, signal }).catch(() => null);
  });
}
