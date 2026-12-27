// The host entry: runs on the machine of each thread that calls it.

import { experimental_defineHostEntry, experimental_spawnPortableOutputProcess } from "@get-bb/plugin-sdk/host";
import { moduleHostContract } from "./module-contract.ts";
import { loadModule, runScript } from "./module-host.ts";
import { readDuetPointer, readDuetPort } from "./duet-connection.ts";
import { locatePaths } from "./duet-api.ts";

type Pointer = NonNullable<ReturnType<typeof readDuetPointer>>;

/** Alpha paths resolved by the Duet on this machine, for module folders and script arguments alike. */
const locate = (pointer: Pointer, addresses: readonly string[], signal: AbortSignal) =>
  locatePaths(`http://127.0.0.1:${readDuetPort(pointer)}`, addresses, signal);

const notInstalled = {
  ok: false, code: "duet_not_installed",
  message: "Duet is not installed on the machine that runs this thread (~/.org.ve68.duet not found).",
} as const;

export default experimental_defineHostEntry({
  contract: moduleHostContract,
  handlers: {
    loadModule: async (input, context) => {
      const pointer = readDuetPointer();
      if (!pointer) return notInstalled;
      const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);
      return loadModule(input, pointer.duetDataPath, addresses => locate(pointer, addresses, signal));
    },
    runScript: async (input, context) => {
      const pointer = readDuetPointer();
      if (!pointer) return notInstalled;
      const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);
      return runScript({
        request: input,
        duetDataPath: pointer.duetDataPath,
        locate: addresses => locate(pointer, addresses, signal),
        spawner: experimental_spawnPortableOutputProcess,
        signal,
      });
    },
  },
});
