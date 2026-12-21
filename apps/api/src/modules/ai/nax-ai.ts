// Server-only. A caller must explicitly select a provider and model.
export async function draftPost(
  provider: string,
  modelId: string,
  brief: string,
) {
  const { createClient, piProtocols, piProviders } =
    await import("@nathapp/nax-ai");
  const client = createClient({
    providers: await piProviders([provider]),
    protocols: piProtocols(),
  });
  const model = await client.model(provider, modelId);
  const result = await client.complete(model, {
    messages: [
      {
        role: "user",
        content:
          "Write a short post using only the supplied brief. Flag unsupported claims for review.\n\n" +
          brief,
      },
    ],
  });
  return result.text;
}
