import { experimental_registerAcpDialect } from "@get-bb/plugin-sdk/provider-bridge/acp";
import { AGY_COMMAND, AGY_PROVIDER } from "./agy";
import { readAgyUsage } from "./agy-usage";

// Keep the SDK's standard ACP session behavior. Only account usage is advertised.
experimental_registerAcpDialect({
  id: AGY_PROVIDER,
  maintenance: {
    readUsage: () => readAgyUsage(AGY_COMMAND),
    loginCommand: "agy login",
    readAccount: async () => null,
    installer() { throw new Error("Duet does not manage Antigravity installation."); },
  },
});

export { experimental_acpProviderBridge as experimental_providerBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";
