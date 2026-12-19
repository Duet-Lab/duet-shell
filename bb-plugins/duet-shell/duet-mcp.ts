const DEFAULT_MCP_TIMEOUT_MS = 3_000;

export interface CallDuetMcpOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function combinedSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// Single transport boundary for Duet's Streamable HTTP MCP endpoint, enforcing
// one end-to-end deadline across handshake + tool call and releasing the
// ephemeral MCP session asynchronously outside the caller's critical path.
export async function callDuetMcpTool(
  mcpUrl: string,
  toolName: string,
  toolArguments: Record<string, unknown>,
  options: CallDuetMcpOptions = {},
): Promise<{ markdown: string; isError: boolean }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const budgetSignal = combinedSignal(
    options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS,
    options.signal,
  );
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  });
  const post = async (method: string, params?: object, id?: number) => {
    const response = await fetchFn(mcpUrl, {
      method: "POST",
      headers,
      signal: budgetSignal,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok) {
      throw new Error(`Duet MCP returned HTTP ${response.status}.`);
    }
    return response;
  };

  const init = await post(
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "duet-shell", version: "0.1.0" },
    },
    1,
  );
  const session = init.headers.get("Mcp-Session-Id");
  const { result: initialized } = (await init.json()) as {
    result?: { protocolVersion?: unknown };
  };
  if (typeof initialized?.protocolVersion !== "string") {
    throw new Error("Duet MCP did not initialize.");
  }
  headers.set("MCP-Protocol-Version", initialized.protocolVersion);
  if (session) headers.set("Mcp-Session-Id", session);

  try {
    const ready = await post("notifications/initialized");
    await ready.body?.cancel();
    const response = await post(
      "tools/call",
      {
        name: toolName,
        arguments: toolArguments,
      },
      2,
    );
    const { result } = (await response.json()) as {
      result?: {
        isError?: boolean;
        content?: readonly { type: string; text?: string }[];
      };
    };
    const markdown = result?.content?.find((part) => part.type === "text")?.text ?? "";
    return { markdown, isError: result?.isError === true };
  } finally {
    if (session) {
      const cleanupHeaders = new Headers(headers);
      void fetchFn(mcpUrl, {
        method: "DELETE",
        headers: cleanupHeaders,
        signal: AbortSignal.timeout(1_000),
      })
        .then((response) => response.body?.cancel())
        .catch(() => {});
    }
  }
}
