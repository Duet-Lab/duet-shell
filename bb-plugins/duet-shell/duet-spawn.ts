import { posix, win32 } from "node:path";
import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { AgentTarget } from "./agent-environment.ts";
import { modelCatalog, ModelCheckError, type CatalogModel } from "./model-catalog.ts";
import {
  focusTicket as ticket,
  tabForTicket,
  threadDestination,
  ticketForSection,
  type IntentTab,
} from "./tabs.ts";
import { loadThreadSection } from "./thread-section.ts";
import type { moduleCliCommands } from "./module-tools.ts";
import type { pageCliCommands } from "./page-cli.ts";

type Sdk = BbPluginApi["sdk"];
type Spawn = Parameters<Sdk["threads"]["spawn"]>[0];
type Input = NonNullable<Spawn["input"]>;
type CallerThread = Awaited<ReturnType<Sdk["threads"]["get"]>>;

function invalid(message: string): never {
  throw new PluginCliError(message, { code: "invalid_value" });
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// An input path names a file on the sending machine, which need not run the
// same system as this one, so it follows the rules of the path, not of this host.
function windowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(path);
}

function absoluteOnSender(path: string): boolean {
  return posix.isAbsolute(path) || windowsPath(path);
}

function onSender(cwd: string, path: string): string {
  if (absoluteOnSender(path)) return path;
  return windowsPath(cwd) ? win32.resolve(cwd, path) : posix.resolve(cwd, path);
}

function senderBasename(path: string): string {
  return windowsPath(path) ? win32.basename(path) : posix.basename(path);
}

// The caller's BB section (walking parentThreadId and side-chat / unsectioned
// fork lineage via the shared derivation policy) is the single source of truth
// for its Workspace Tab.
export async function resolveCallerTab(
  sdk: Sdk,
  intents: readonly IntentTab[],
  threadId: string | undefined,
  child: boolean,
  signal?: AbortSignal,
  loadedCaller?: CallerThread,
): Promise<{ tab: string; caller: CallerThread }> {
  if (!threadId) invalid("Outside a BB thread, specify --tab (or --workspace) and --agent.");
  const first = loadedCaller ?? (await sdk.threads.get({ threadId, signal }));
  const sectionId = await loadThreadSection(sdk.threads, first, signal);
  const tab = ticketForSection(intents, sectionId);
  if (!tab) {
    throw new PluginCliError("The calling thread does not belong to a Duet Workspace Tab.", {
      code: "missing_intent",
      hint: child
        ? "Report this to the user. A child needs a parent in a Workspace Tab. Do not substitute an independent thread."
        : "Specify the intended workspace ticket with --tab (or --workspace).",
    });
  }
  return { tab, caller: first };
}

export type LaunchContext = {
  intents: readonly IntentTab[];
  prepareAgent(name: string, tab: string, providerId: string, expectedProjectId?: string): Promise<AgentTarget>;
};

function checkIntent<T>(lookup: () => T): T {
  try {
    return lookup();
  } catch (error) {
    invalid(detail(error) + " Check the ticket field in your Workspace Tab files.");
  }
}

function displayModels(rows: CatalogModel[]) {
  return rows.map(({ name, efforts, unavailable }) =>
    `${name}\t${unavailable ? "Unavailable: " + unavailable : efforts.join(" ")}`
  ).join("\n");
}

function dispatchTime(value: string | undefined) {
  if (value === undefined) return;
  const now = Date.now();
  const units = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  const duration = /^(\d+)([smhd])$/.exec(value);
  if (!duration && !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value)) {
    invalid("--send-at requires a timestamp or a duration such as 10m.");
  }
  const time = duration
    ? now + Number(duration[1]) * units[duration[2] as keyof typeof units]
    : Date.parse(value);
  if (!Number.isFinite(new Date(time).getTime()) || time <= now)
    invalid("--send-at must be in the future.");
  return time;
}

function sessionOptions(values: string[]) {
  const options: Record<string, string | boolean> = Object.create(null);
  for (const assignment of values) {
    const i = assignment.indexOf("=");
    const key = assignment.slice(0, i);
    const value = assignment.slice(i + 1);
    if (i <= 0 || !value || key in options) invalid("Use --option name=value once per option.");
    options[key] = value === "true" ? true : value === "false" ? false : value;
  }
  return values.length ? options : undefined;
}

function textInput(prompt: string, plan: boolean): Input[number] {
  if (!prompt.trim()) invalid("The first message must not be empty.");
  if (!plan) return { type: "text", text: prompt, mentions: [] };
  return {
    type: "text",
    text: `/plan ${prompt}`,
    mentions: [
      {
        start: 0,
        end: 5,
        resource: {
          kind: "command",
          trigger: "/",
          name: "plan",
          label: "plan",
          origin: "builtin",
          source: "command",
          argumentHint: null,
        },
      },
    ],
  };
}

const string = (description: string) => ({ type: "string", description }) as const;
const flag = (description: string) => ({ type: "boolean", description }) as const;

/**
 * Start a thread. BB either refuses, and then no thread exists, or doesn't
 * confirm, and then one may: starting another would risk a duplicate.
 */
export function spawnThread(sdk: Pick<Sdk, "threads">, request: Parameters<Sdk["threads"]["spawn"]>[0]) {
  return sdk.threads.spawn(request).catch((error: unknown) => {
    // The SDK's HTTP error class isn't exported by the plugin runtime.
    const status = error instanceof Error && "status" in error ? error.status : undefined;
    if (typeof status === "number" && status >= 400 && status < 500 && status !== 408) {
      const reason = detail(error).replace(/^HTTP \d{3}:\s*/, "");
      const hint = status === 429 ? "Wait before retrying." :
        status === 409 ? "Resolve the conflict before retrying." : "Correct the request before retrying.";
      throw new PluginCliError(`BB rejected the launch (HTTP ${status}): ${reason}`, {
        code: "spawn_rejected", hint,
      });
    }
    throw new PluginCliError(`BB did not confirm the launch: ${detail(error)}`, {
      code: "spawn_unconfirmed",
      hint: "Check bb thread list before retrying to avoid a duplicate.",
    });
  });
}

export function createDuetCli(
  sdk: Sdk,
  refresh: () => Promise<LaunchContext>,
  catalog = modelCatalog(sdk),
  moreCommands?: ReturnType<typeof moduleCliCommands> & ReturnType<typeof pageCliCommands>,
) {
  const cli = defineCli({
    usageErrorExitCode: 2,
    name: "duet",
    summary: "Start BB threads in Duet Workspace Tabs, open pages in their sidebars, and use this thread's Duet modules.",
    commands: {
      ...moreCommands,
      models: cliCommand({
        summary: "List personal model names and supported effort levels for bb duet spawn.",
        options: { json: flag("Include provider and exact model IDs in JSON.") },
        async run({ options }, { signal }) {
          try {
            const rows = await catalog.list(signal);
            return { exitCode: 0, stdout: options.json ? JSON.stringify(rows) : displayModels(rows) };
          } catch (error) {
            if (!(error instanceof ModelCheckError)) throw error;
            const { code, message, hint, models, unchecked } = error;
            return {
              exitCode: 1,
              stderr: `${message}\n${hint}`,
              stdout: options.json
                ? JSON.stringify({ ok: false, error: { code, message, hint }, models, unchecked })
                : displayModels(models),
            };
          }
        },
      }),
      spawn: cliCommand({
        summary: "Start an independent thread or delegate to a child in your Workspace Tab.",
        description:
          "Inherit the calling thread's agent and workspace tab, not its directory. Outside a thread, " +
          "specify both --tab (or --workspace) and --agent. Always choose a model and effort from bb duet models. " +
          "Example: bb duet spawn --child --agent Editor --model swift --effort high 'Review chapter two.'",
        positionals: [
          {
            name: "message",
            description: "First message, unless using --prompt or --prompt-file.",
          },
        ],
        options: {
          tab: {
            ...string("Workspace ticket for an independent thread, e.g. ABCX01. Incompatible with --child."),
            aliases: ["workspace"],
          },
          agent: string("Exact Duet agent name. Omit to reuse the calling agent."),
          child: { ...flag("Report back to this thread."), aliases: ["parent-self"] },
          prompt: { ...string("First message. Piped input must be a single line."), stdin: true },
          "prompt-file": string("UTF-8 file on the invoking machine, not stdin."),
          "parent-notifications": {
            type: "enum",
            values: ["auto", "stuck", "off"],
            description: "When to notify the parent.",
          },
          "input-machine": string("Machine ID for input files when running outside a thread."),
          "send-at": {
            hidden: true,
            ...string(
              "Future ISO timestamp (server time unless offset specified) or duration: 30s, 10m, 2h, 7d.",
            ),
          },
          model: { ...string("Personal model name from bb duet models."), required: true },
          effort: { ...string("Effort level listed for that model."), required: true },
          "permission-mode": {
            type: "enum",
            values: ["accept-edits", "auto", "full"],
            description: "Authorized permission mode.",
          },
          "service-tier": string("Provider service tier."),
          option: { ...string("Session option name=value (repeatable)."), repeatable: true },
          title: string("Thread title."),
          visibility: {
            hidden: true,
            type: "enum",
            values: ["visible", "hidden"],
            description: "Thread visibility.",
          },
          "lifecycle-owner-thread": {
            ...string("Archive and delete with this thread."),
            hidden: true,
          },
          file: { ...string("Attach a file (repeatable)."), repeatable: true },
          image: { ...string("Attach an image (repeatable)."), repeatable: true },
          pinned: { ...flag("Pin the thread."), hidden: true },
          plan: flag("Send the provider's /plan command."),
          json: flag("Print the BB thread as JSON."),
        },
        async run({ options: o, positionals }, ctx) {
          const { signal } = ctx;
          const threadId = ctx.threadId?.trim() || undefined;
          for (const [key, value] of Object.entries(o)) {
            if (
              (typeof value === "string" && !value.trim()) ||
              (Array.isArray(value) && value.some((v) => !v.trim()))
            )
              invalid(`--${key} must not be blank.`);
          }
          if (
            [o.prompt, o["prompt-file"], positionals.message].filter((v) => v !== undefined)
              .length !== 1
          )
            invalid("Supply one message, --prompt, or --prompt-file.");
          if (o.child && o.tab)
            invalid("--child and --tab are mutually exclusive. Omit --tab to delegate here, or omit --child to start an independent thread.");
          if (o.child && !threadId) invalid("--child requires a calling BB thread.");
          if (!threadId && (!o.agent || !o.tab))
            invalid("Outside a BB thread, specify --tab and --agent.");
          if (o["parent-notifications"] && !o.child)
            invalid("--parent-notifications requires --child.");
          if (o["prompt-file"] === "-")
            invalid('Use --prompt "$(cat)" for multiline stdin or pass a file path.');
          let explicitTab: string | undefined;
          if (o.tab !== undefined) {
            explicitTab = ticket(o.tab);
            if (!explicitTab) invalid(`Invalid --tab "${o.tab}". Use a ticket number such as ABCX01.`);
          }
          const sendAt = dispatchTime(o["send-at"]);
          const options = sessionOptions(o.option);
          const context = await refresh();
          let caller: Promise<CallerThread> | undefined;
          function currentThread() {
            if (!threadId)
              invalid(
                "Outside a BB thread, specify --agent. For input files, also specify --input-machine.",
              );
            return (caller ??= sdk.threads.get({ threadId, signal }));
          }
          let tab: string;
          if (explicitTab !== undefined) {
            tab = explicitTab;
          } else {
            const resolved = await resolveCallerTab(
              sdk,
              context.intents,
              threadId,
              o.child,
              signal,
              await currentThread(),
            );
            tab = resolved.tab;
          }
          checkIntent(() => tabForTicket(context.intents, tab));
          const execution = await catalog.resolve(o.model, o.effort, signal);
          // A plugin command runs on the BB server, not necessarily on the caller's host.
          let callerHost: string | undefined;
          async function callingMachine() {
            if (callerHost) return callerHost;
            if (!threadId)
              invalid(
                "Outside a thread, pass --input-machine for input files.",
              );
            const { environmentId } = await currentThread();
            if (!environmentId) invalid("The calling thread has no environment.");
            const { hostId } = await sdk.environments.get({ environmentId, signal });
            if (!hostId) invalid("The calling environment has no machine.");
            return (callerHost = hostId);
          }
          // The input's absolute path on the sending machine.
          function senderInput(path: string): string {
            if (!absoluteOnSender(path) && !ctx.cwd) invalid("Supply an absolute input path.");
            return ctx.cwd ? onSender(ctx.cwd, path) : path;
          }
          async function read(path: string, at = senderInput(path)) {
            return sdk.files.read({
              hostId: o["input-machine"] ?? (await callingMachine()),
              path: at,
              signal,
            }).catch((error: unknown) => {
              signal?.throwIfAborted();
              throw new PluginCliError(`Cannot read input "${path}": ${detail(error)}`, {
                code: "input_unavailable", hint: "Check the file path on the sending machine.",
              });
            });
          }

          let prompt = o.prompt ?? positionals.message;
          if (prompt === undefined) {
            const file = await read(o["prompt-file"]!);
            if (file.contentEncoding !== "utf8") invalid("--prompt-file must contain UTF-8 text.");
            prompt = file.content;
          }
          const input: Input = [textInput(prompt, o.plan)];

          // Read all inputs from the sender before creating the target or uploading anything.
          const attachments = [];
          for (const kind of ["file", "image"] as const) {
            for (const path of o[kind]) {
              const at = senderInput(path);
              const file = await read(path, at);
              attachments.push({ kind, path, filename: senderBasename(at), file });
            }
          }

          let name = o.agent;
          let expectedProjectId: string | undefined;
          if (!name) {
            expectedProjectId = (await currentThread()).projectId;
            name = (await sdk.projects.get({ projectId: expectedProjectId, signal })).name;
          }
          signal?.throwIfAborted();
          let target: AgentTarget;
          try {
            target = await context.prepareAgent(name, tab, execution.providerId, expectedProjectId);
          } catch (error) {
            if (error instanceof PluginCliError && error.code !== "agent_unavailable") throw error;
            throw new PluginCliError(`Cannot launch ${name} in ${tab}: ${detail(error)}`, {
              code: "agent_unavailable",
              hint: o.agent ? "Check the agent installation and its BB project." :
                "Check the calling project or specify --agent explicitly.",
            });
          }
          const { projectId, environmentId } = target;
          for (const { kind, path, filename, file } of attachments) {
            signal?.throwIfAborted();
            const uploaded = await sdk.projects.attachments.upload({
              projectId,
              filename,
              mimeType: file.mimeType,
              clientFile: Buffer.from(file.content, file.contentEncoding),
            }).catch((error: unknown) => {
              signal?.throwIfAborted();
              throw new PluginCliError(`Cannot upload "${path}": ${detail(error)}`, {
                code: "upload_failed", hint: "No thread was started. Check the attachment and retry.",
              });
            });
            input.push({
              type: kind === "image" ? "localImage" : "localFile",
              path: uploaded.path,
            });
          }
          // Preparing an environment and uploading files can outlive a tab edit.
          const latest = await refresh();
          const destination = checkIntent(() => threadDestination(latest.intents, tab));
          if (
            !o.tab &&
            (await resolveCallerTab(sdk, latest.intents, threadId, o.child, signal)).tab !== tab
          )
            invalid("The calling thread's Workspace Tab changed. Check the destination before retrying.");
          signal?.throwIfAborted();
          const thread = await spawnThread(sdk, {
            ...destination,
            ...execution,
            projectId,
            environment: { type: "reuse", environmentId },
            input,
            sendAt,
            parentThreadId: o.child ? threadId : undefined,
            parentNotifications: o["parent-notifications"],
            senderThreadId: threadId,
            lifecycleOwnerThreadId: o["lifecycle-owner-thread"],
            permissionMode: o["permission-mode"],
            serviceTier: o["service-tier"],
            sessionOptions: options,
            title: o.title,
            visibility: o.visibility,
            pinned: o.pinned || undefined,
          });
          return {
            exitCode: 0,
            stdout: o.json
              ? JSON.stringify(thread)
              : `Thread spawned: ${thread.id} (Workspace Tab: ${tab})`,
          };
        },
      }),
    },
  });

  // Keep the SDK's required flags, usage, and suggestions. A parse failure
  // never reaches run(), including commands copied from older agent sessions.
  return {
    ...cli,
    async run(argv: string[], ctx: Parameters<typeof cli.run>[1]) {
      const result = await cli.run(argv, ctx);
      if (result.exitCode !== 2 || argv[0] !== "spawn") return result;
      if (!argv.some(arg => /^--(provider|reasoning-level|project|environment|parent-thread|machine|new-environment)(=|$)/.test(arg))
          && argv.some(arg => /^--model(=|$)/.test(arg))
          && argv.some(arg => /^--effort(=|$)/.test(arg))) return result;
      const hint = "Use bb duet models, then --model <name> --effort <level> instead of a provider or version. " +
        "For a child, pass --child without --tab. Choose the agent with --agent, not a project or environment.";
      if (result.stdout) {
        const body = JSON.parse(result.stdout);
        body.error.hint = [hint, body.error.hint].filter(Boolean).join(" ");
        result.stdout = JSON.stringify(body);
      }
      return { ...result, stderr: `${result.stderr}\n${hint}\n` };
    },
  };
}
