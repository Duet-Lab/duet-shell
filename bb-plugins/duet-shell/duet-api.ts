/** A refusal by Duet, or no usable answer from it: then `status` is null and the outcome is unknown. */
export class DuetError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

export interface DuetRequest {
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export type LocatedPath = { address: string; path: string; root: string; exists: boolean; canonical: string };
export type PathResult = LocatedPath | { address: string; error: string; code: string };

/** The same address service for the explorer and the machine running a module. */
export async function locatePaths(
  backendUrl: string, addresses: readonly string[], signal?: AbortSignal,
): Promise<PathResult[]> {
  if (!addresses.length) return [];
  const result = await callDuet<{ paths: PathResult[] }>(backendUrl, "/paths/resolve", {
    body: { addresses }, timeoutMs: 15_000, signal,
  });
  if (!Array.isArray(result?.paths) || result.paths.length !== addresses.length) {
    throw new DuetError("Duet returned an incomplete list of paths.", null);
  }
  return result.paths;
}

/** Call the Duet server on this machine. With a body it is a POST, without one a GET. */
export async function callDuet<T>(
  backendUrl: string, path: string, { body, timeoutMs = 30_000, signal, fetchImpl = fetch }: DuetRequest = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let answer: unknown;
  try {
    response = await fetchImpl(backendUrl + path, {
      ...(body === undefined ? {} : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await response.text();
    try {
      answer = JSON.parse(text);
    } catch {
      // A cut answer to a request that went through says nothing about what Duet did.
      if (response.ok) throw new Error("its answer is cut short");
      answer = null;
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw new DuetError(
      timeout.aborted ? "Duet didn't answer in time." : `Duet is unreachable: ${error instanceof Error ? error.message : error}`,
      null,
    );
  }
  if (response.ok) return answer as T;
  const { error, reason } = (answer ?? {}) as { error?: unknown; reason?: unknown };
  const detail = String(error ?? reason ?? `HTTP ${response.status}`).replace(/^Error: /, "");
  throw new DuetError(
    response.status === 404 && !error ? "This version of Duet has no focus tabs. Update Duet Host." : detail,
    response.status,
  );
}
