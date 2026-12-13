import { basename, isAbsolute, resolve } from "node:path";
import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { agentProjects, type Agent } from "./agent-target.ts";
import type { IntentTab } from "./intent-sections.ts";

type Sdk = BbPluginApi["sdk"];
type Spawn = Parameters<Sdk["threads"]["spawn"]>[0];
type Input = NonNullable<Spawn["input"]>;

// Duet ticket numbers, never free-form text from writable thread metadata.
function ticket(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^@?[A-Z]{3}[A-Z0-9][0-9]{2}$/.test(value)) return;
  return value.replace(/^@/, "");
}

export function tabInstructions(value: unknown): string {
  const tab = ticket(value);
  if (tab) return `Your Intent Tab is ${tab}.`;
  return value === undefined
    ? "At the start of this session, Duet Shell had no Intent Tab on record for this thread."
    : "At the start of this session, Duet Shell found invalid Intent Tab metadata for this thread.";
}

function invalid(message: string): never {
  throw new PluginCliError(message, { code: "invalid_value" });
}

function destination(tabs: readonly IntentTab[], value: string) {
  const tab = ticket(value);
  if (!tab) invalid("--tab requires a focus ticket number such as ABCX01.");
  const matches = tabs.filter((t) => ticket(t.ticket) === tab);
  if (!matches.length) invalid(`No Intent Tab declares ticket: ${tab}.`);
  if (matches.length !== 1) invalid(`Multiple Intent Tabs declare ticket: ${tab}.`);
  return { sectionId: matches[0].sectionId, pluginMetadata: { tab } };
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

function providerInputs(
  value: string | undefined,
  option: string,
  schema: unknown,
  acceptsEmpty?: boolean,
) {
  if (schema == null) {
    if (value !== undefined) invalid(`This provider takes no ${option}.`);
    return null;
  }
  if (value === undefined) {
    if (acceptsEmpty) return {};
    invalid(`This provider requires ${option}.`);
  }
  try {
    return JSON.parse(value);
  } catch {
    invalid(`${option} requires JSON.`);
  }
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

export function createDuetCli(
  sdk: Sdk,
  listTabs: () => Promise<readonly IntentTab[]>,
  lookupAgent: (name: string) => Promise<Agent>,
) {
  const resolveProject = agentProjects(sdk);
  return defineCli({
    name: "duet",
    summary: "Start BB threads in Duet Intent Tabs.",
    commands: {
      spawn: cliCommand({
        summary: "Create an independent or child thread in an explicit Intent Tab.",
        description:
          "Reuse the calling agent and its environment, or name a deployed agent. " +
          "A missing BB project is created for the selected installation. " +
          "Example: bb duet spawn --tab ABCX01 --agent Editor --child 'Review chapter two.'",
        positionals: [
          {
            name: "message",
            description: "First message, unless using --prompt or --prompt-file.",
          },
        ],
        options: {
          tab: { ...string("Target Intent Tab's focus ticket, e.g. ABCX01."), required: true },
          agent: string("Exact Duet agent name. Omit to reuse the calling agent."),
          child: { ...flag("Report back to this thread."), aliases: ["parent-self"] },
          project: { ...string("Target BB project ID."), hidden: true },
          prompt: { ...string("First message. Piped input must be a single line."), stdin: true },
          "prompt-file": string("UTF-8 file on the invoking machine, not stdin."),
          "parent-thread": { ...string("Explicit parent thread ID."), hidden: true },
          "parent-notifications": {
            type: "enum",
            values: ["auto", "stuck", "off"],
            description: "When to notify the parent.",
          },
          environment: {
            ...string("Existing environment ID or absolute workspace path."),
            hidden: true,
          },
          machine: {
            ...string("Target machine ID for a workspace path or a new environment."),
            aliases: ["host"],
            hidden: true,
          },
          "input-machine": string("Machine ID for input files when running outside a thread."),
          "new-environment": {
            hidden: true,
            type: "enum",
            values: ["personal", "worktree"],
            description: "Provision a new environment.",
          },
          "base-branch": { ...string("Base branch for a new worktree."), hidden: true },
          "environment-provider": {
            ...string("Provision an environment using this provider ID."),
            hidden: true,
          },
          "environment-inputs": { ...string("Environment provider inputs as JSON."), hidden: true },
          "new-machine": { ...string("Machine provider ID for a new environment."), hidden: true },
          "machine-inputs": { ...string("Machine provider inputs as JSON."), hidden: true },
          "send-at": {
            hidden: true,
            ...string(
              "Future ISO timestamp (server time unless offset specified) or duration: 30s, 10m, 2h, 7d.",
            ),
          },
          provider: string("Provider ID."),
          model: string("Model ID."),
          "reasoning-level": {
            ...string("Reasoning level supported by the model."),
            aliases: ["effort"],
          },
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
          if (o.child && o["parent-thread"])
            invalid("Choose --child or --parent-thread, not both.");
          const parentThreadId = o.child ? threadId : o["parent-thread"];
          if (o.child && !parentThreadId) invalid("--child requires a calling BB thread.");
          if (o.agent && o.project) invalid("Choose --agent or --project, not both.");
          if (
            !o.project &&
            (o.environment || o.machine || o["new-environment"] || o["environment-provider"])
          )
            invalid("Explicit BB environment options require --project, not --agent.");
          if (
            [o.environment, o["new-environment"], o["environment-provider"]].filter(Boolean)
              .length > 1
          )
            invalid("Choose one environment.");
          if (o.machine && o["new-machine"]) invalid("Choose one machine.");
          if (
            (o["environment-inputs"] || o["new-machine"] || o["machine-inputs"]) &&
            !o["environment-provider"]
          )
            invalid("Machine provisioning and provider inputs require --environment-provider.");
          if (o["parent-notifications"] && !parentThreadId)
            invalid("Parent notifications require a parent.");
          if (o["base-branch"] && o["new-environment"] !== "worktree")
            invalid("--base-branch requires --new-environment worktree.");
          if (o["prompt-file"] === "-")
            invalid('Use --prompt "$(cat)" for multiline stdin or pass a file path.');
          const sendAt = dispatchTime(o["send-at"]);
          const target = destination(await listTabs(), o.tab);
          const options = sessionOptions(o.option);
          let caller: ReturnType<Sdk["threads"]["get"]> | undefined;
          function currentThread() {
            if (!threadId)
              invalid(
                "Outside a BB thread, specify --agent. For input files, also specify --input-machine.",
              );
            return (caller ??= sdk.threads.get({ threadId, signal }));
          }
          // A plugin command runs on the BB server, not necessarily on the caller's host.
          let callerHost: string | undefined;
          async function callingMachine() {
            if (callerHost) return callerHost;
            if (!threadId)
              invalid(
                "Pass --input-machine for files or --machine for a workspace path outside a thread.",
              );
            const { environmentId } = await currentThread();
            if (!environmentId) invalid("The calling thread has no environment.");
            const { hostId } = await sdk.environments.get({ environmentId, signal });
            if (!hostId) invalid("The calling environment has no machine.");
            return (callerHost = hostId);
          }
          async function read(path: string) {
            if (!isAbsolute(path) && !ctx.cwd) invalid("Supply an absolute input path.");
            return sdk.files.read({
              hostId: o["input-machine"] ?? (await callingMachine()),
              path: isAbsolute(path) ? path : resolve(ctx.cwd!, path),
              signal,
            });
          }

          let prompt = o.prompt ?? positionals.message;
          if (prompt === undefined) {
            const file = await read(o["prompt-file"]!);
            if (file.contentEncoding !== "utf8") invalid("--prompt-file must contain UTF-8 text.");
            prompt = file.content;
          }
          const input: Input = [textInput(prompt, o.plan)];

          let projectId = o.project;
          let environment: Spawn["environment"] = { type: "project-default" };
          if (o.agent) {
            const agent = await lookupAgent(o.agent);
            signal?.throwIfAborted();
            ({ projectId, environment } = await resolveProject(agent));
          } else if (!projectId) {
            const current = await currentThread();
            if (!current.environmentId)
              invalid("The current agent has no environment. Specify --agent.");
            projectId = current.projectId;
            environment = { type: "reuse", environmentId: current.environmentId };
          } else if (o["environment-provider"]) {
            const providers = await sdk.environments.listProviders({ projectId });
            const provider = providers.find((p) => p.id === o["environment-provider"]);
            if (!provider) invalid("Unknown --environment-provider for this project.");
            const inputs = providerInputs(
              o["environment-inputs"],
              "--environment-inputs",
              provider.inputs,
              provider.acceptsEmptyInputs,
            );
            environment = { type: "provider", environmentProviderId: provider.id, inputs };
            if (provider.machineProviderId) {
              if (o.machine || o["new-machine"]) invalid("This provider selects its own machine.");
              const args = providerInputs(
                o["machine-inputs"],
                "--machine-inputs",
                provider.machineInputs,
                provider.machineAcceptsEmptyInputs,
              );
              if (provider.machineInputs != null) {
                environment.machine = {
                  type: "new",
                  machineProviderId: provider.machineProviderId,
                  inputs: args,
                };
              }
            } else if (o["new-machine"]) {
              const machines = await sdk.hosts.experimental_listProviders();
              const machine = machines.find((m) => m.id === o["new-machine"]);
              if (!machine) invalid("Unknown --new-machine provider.");
              environment.machine = {
                type: "new",
                machineProviderId: machine.id,
                inputs: providerInputs(
                  o["machine-inputs"],
                  "--machine-inputs",
                  machine.inputs,
                  machine.acceptsEmptyInputs,
                ),
              };
            } else {
              if (o["machine-inputs"]) invalid("--machine-inputs requires a new machine.");
              environment.machine = {
                type: "existing",
                hostId: o.machine ?? (await callingMachine()),
              };
            }
          } else if (o.environment && !isAbsolute(o.environment)) {
            if (o.machine || /[\\/]/.test(o.environment) || /^(?:\.{1,2}$|~)/.test(o.environment))
              invalid("Use an absolute workspace path or an environment ID without --machine.");
            environment = { type: "reuse", environmentId: o.environment };
          } else if (o.environment || o.machine || o["new-environment"]) {
            const base = o["base-branch"];
            environment = {
              type: "host",
              hostId: o.machine ?? (await callingMachine()),
              workspace:
                o["new-environment"] === "worktree"
                  ? {
                      type: "managed-worktree",
                      baseBranch: base ? { kind: "named", name: base } : { kind: "default" },
                    }
                  : o["new-environment"] === "personal"
                    ? { type: "personal" }
                    : { type: "unmanaged", path: o.environment ?? null },
            };
          }

          for (const kind of ["file", "image"] as const) {
            for (const path of o[kind]) {
              const file = await read(path);
              const uploaded = await sdk.projects.attachments.upload({
                projectId,
                filename: basename(path),
                mimeType: file.mimeType,
                clientFile: Buffer.from(file.content, file.contentEncoding),
              });
              input.push({
                type: kind === "image" ? "localImage" : "localFile",
                path: uploaded.path,
              });
            }
          }
          signal?.throwIfAborted();
          const thread = await sdk.threads.spawn({
            ...target,
            projectId,
            environment,
            input,
            sendAt,
            parentThreadId,
            parentNotifications: o["parent-notifications"],
            senderThreadId: threadId,
            lifecycleOwnerThreadId: o["lifecycle-owner-thread"],
            providerId: o.provider,
            model: o.model,
            reasoningLevel: o["reasoning-level"],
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
              : `Thread spawned: ${thread.id} (Intent Tab: ${target.pluginMetadata.tab})`,
          };
        },
      }),
    },
  });
}
