import { deepStrictEqual, equal, rejects } from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { callDuetMcpTool } from "./duet-mcp.ts";

test("a tool call runs in its own MCP session within one deadline", async () => {
  const calls: string[] = [];
  let stepDelayMs = 0;
  let isError = false;
  const fetchImpl = (async (_url, init) => {
    equal(new Headers(init?.headers).get("Mcp-Session-Id"), calls.length ? "sess-1" : null);
    if (init?.method === "DELETE") {
      calls.push("DELETE");
      return new Response(null, { status: 204 });
    }
    await delay(stepDelayMs, undefined, { signal: init?.signal ?? undefined });
    const { method, params } = JSON.parse(String(init?.body));
    calls.push(method);
    if (method === "initialize") {
      return Response.json(
        { result: { protocolVersion: "2025-03-26" } },
        { headers: { "Mcp-Session-Id": "sess-1" } },
      );
    }
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    deepStrictEqual(params, { name: "resolve_paths", arguments: { paths: ["@Desk"] } });
    return Response.json({ result: { isError, content: [{ type: "text", text: "answer" }] } });
  }) as typeof fetch;
  const run = (timeoutMs?: number) => {
    calls.length = 0;
    return callDuetMcpTool("http://127.0.0.1/mcp", "resolve_paths", { paths: ["@Desk"] }, { fetchImpl, timeoutMs });
  };

  deepStrictEqual(await run(), { markdown: "answer", isError: false });
  deepStrictEqual(calls, ["initialize", "notifications/initialized", "tools/call", "DELETE"]);
  isError = true;
  equal((await run()).isError, true);
  stepDelayMs = 60;
  await rejects(run(110), /abort|timeout/i);
});
