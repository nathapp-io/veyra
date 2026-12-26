import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Client, RawProvider } from "@nathapp/nax-ai";

type Sdk = Pick<typeof import("@nathapp/nax-ai"), "createClient" | "piProtocols">;
type AiClient = Pick<Client, "model" | "complete">;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const KEY = /^[\x21-\x7e]+$/;

/**
 * One client for the selected provider. With VEYRA_AI_GATEWAY_URL set, requests
 * go to that address with the key from VEYRA_AI_GATEWAY_KEY_FILE and never fall
 * back to the provider. Otherwise Nax-AI resolves the provider's own credential.
 */
export async function createAiClient(
  sdk: Sdk,
  providers: readonly RawProvider[],
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AiClient> {
  if (env.VEYRA_AI_GATEWAY_URL === undefined) {
    return sdk.createClient({ providers, protocols: sdk.piProtocols(), transportRetries: 0 });
  }
  const { url, baseUrl } = gatewayRoute(env.VEYRA_AI_GATEWAY_URL, provider);
  const key = await gatewayKey(env.VEYRA_AI_GATEWAY_KEY_FILE);
  // The gateway option refuses redirects, so a prompt never leaves the gateway.
  const client = sdk.createClient({
    providers,
    protocols: (options) => sdk.piProtocols({ ...options, gateway: { url, key: async () => key } }),
    providerOverrides: [{ provider, baseUrl }],
    transportRetries: 0,
  });
  return {
    model: (id, model) => client.model(id, model),
    // Some providers behind a gateway refuse a request without a session.
    complete: (model, request) => client.complete(model, { sessionId: randomUUID(), ...request }),
  };
}

/**
 * Splits `<gateway>/p/<provider><path>`. Nax-AI swaps the host of baseUrl for
 * `<gateway>/p/<provider>` and keeps its path; `.invalid` never resolves.
 */
function gatewayRoute(raw: string, provider: string): { url: string; baseUrl: string } {
  const address = new URL(raw);
  const secure = address.protocol === "https:" ||
    (address.protocol === "http:" && LOOPBACK.has(address.hostname));
  const route = `/p/${provider}`;
  const path = address.pathname.replace(/\/+$/, "");
  const start = `${path}/`.indexOf(`${route}/`);
  if (!secure || start < 0 || address.username || address.password || address.search || address.hash) {
    throw new Error("Invalid AI gateway address");
  }
  return {
    url: address.origin + path.slice(0, start),
    baseUrl: `https://gateway.invalid${path.slice(start + route.length)}`,
  };
}

async function gatewayKey(path: string | undefined): Promise<string> {
  if (!path) throw new Error("AI gateway key file is not configured");
  const key = (await readFile(path, "utf8")).trim();
  if (!KEY.test(key)) throw new Error("Invalid AI gateway key file");
  return key;
}
