// Explicitly invoked after connection. Never included in test/*.test.mjs.
import { pathToFileURL } from "node:url";
import { lookup } from "../dist/modules/social/grants-store.js";

export async function checkIdentity(account, expected, transport = fetch) {
  if (
    !account ||
    account.paused ||
    !["instagram", "facebook", "x"].includes(account.network) ||
    !/^\d{1,40}$/.test(expected)
  )
    return false;
  const grant = lookup(account);
  if (
    !grant?.token ||
    grant.expiresAt <= Date.now() ||
    grant.nativeId !== expected
  )
    return false;
  const url = {
    x: "https://api.x.com/2/users/me",
    facebook: "https://graph.facebook.com/v27.0/me?fields=id",
    instagram:
      "https://graph.instagram.com/v27.0/me?fields=user_id,username,account_type",
  }[account.network];
  const response = await transport(url, {
    method: "GET",
    headers: { Authorization: "Bearer " + grant.token },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return false;
  const body = await response.json();
  const actual =
    account.network === "x"
      ? body.data?.id
      : account.network === "instagram"
        ? body.user_id
        : body.id;
  return actual === expected;
}
async function main() {
  const env = process.env;
  const [mode, network, local, expected] = process.argv.slice(2);
  if (
    mode !== "--approved-read" ||
    !local ||
    !expected ||
    !env.VEYRA_SOCIAL_OWNER_KEY ||
    env.VEYRA_SOCIAL_LIVE === "yes" ||
    env.VEYRA_SOCIAL_SYNC === "1" ||
    env.VEYRA_SOCIAL_RENEW === "1"
  )
    return false;
  const response = await fetch("http://127.0.0.1:8080/social", {
    headers: { Authorization: "Bearer " + env.VEYRA_SOCIAL_OWNER_KEY },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return false;
  const { data } = await response.json();
  if (!data?.durable || data.live) return false;
  const account = data.accounts.find(
    (a) => a.id === local && a.network === network,
  );
  return checkIdentity(account, expected);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (await main().catch(() => false))
    console.log("Approved provider identity matched.");
  else {
    console.error(
      "Identity check unavailable or mismatched. Check approved account and local settings.",
    );
    process.exitCode = 1;
  }
}
