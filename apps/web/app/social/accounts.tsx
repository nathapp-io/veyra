import { useState } from "react";
import type { Account, Network, SocialView } from "@veyra/contracts";
import {
  form,
  label,
  networks,
  request,
  value,
  type Save,
  type Sync,
} from "./shared";

export function Accounts({
  b,
  brand,
  accounts,
  changeBrand,
  save,
  sync,
  secret,
}: {
  b: SocialView;
  brand: string;
  accounts: Account[];
  changeBrand: (brand: string) => void;
  save: Save;
  sync: Sync;
  secret: string;
}) {
  return (
    <>
      <div className="grid">
        <form
          className="box"
          key={"brand" + b.brands.length}
          onSubmit={form((f) =>
            save({ op: "brand", name: value(f, "brand") }, () =>
              changeBrand(value(f, "brand").trim()),
            ),
          )}
        >
          <h2>Create a brand</h2>
          <label>
            Brand name
            <input required name="brand" placeholder="Tech Lab" />
          </label>
          <button>Add brand</button>
        </form>
        {!!b.brands.length && (
          <form
            className="box"
            key={brand + b.accounts.length}
            onSubmit={form((f) =>
              save(
                {
                  op: "account",
                  brand: value(f, "brand"),
                  name: value(f, "name"),
                  network: value(f, "network") as Network,
                  language: value(f, "language"),
                },
                () => changeBrand(value(f, "brand")),
              ),
            )}
          >
            <h2>Add a manual account</h2>
            <div className="line">
              <select
                aria-label="Destination brand"
                defaultValue={brand || b.brands[0]}
                name="brand"
              >
                {b.brands.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              <select name="network" aria-label="Network">
                {Object.entries(networks).map(([k, n]) => (
                  <option value={k} key={k}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div className="line">
              <label>
                Handle or Page name
                <input required name="name" />
              </label>
              <label>
                Language
                <input required name="language" defaultValue="English" />
              </label>
            </div>
            <button>Add account</button>
          </form>
        )}
      </div>
      {accounts.map((a) => (
        <div className="box line" key={a.id}>
          <b>{label(a)}</b>
          <span>{a.brand}</span>
          <button onClick={() => save({ op: "toggle", id: a.id })}>
            {a.paused ? "Resume account" : "Pause account"}
          </button>
          {secret && b.durable && a.network !== "tiktok" && (
            <>
              <Connection a={a} secret={secret} />
              {a.network !== "x" && (
                <button onClick={() => sync(a)}>Import recent activity</button>
              )}
            </>
          )}
        </div>
      ))}
    </>
  );
}
function Connection({ a, secret }: { a: Account; secret: string }) {
  const [state, set] = useState<{
      url?: string;
      choices?: { name: string; nativeId: string }[];
      nativeId?: string;
      connected?: boolean;
    }>({}),
    [note, msg] = useState("");
  async function grant(op: string, params = {}) {
    msg("Checking…");
    try {
      const r = await request<typeof state>("social/grants", secret, {
        account: a.id,
        op,
        ...params,
      });
      set(r);
      msg(
        r.connected
          ? "Connected · " + r.nativeId
          : op === "status" || op === "disconnect"
            ? "Disconnected"
            : "",
      );
    } catch {
      msg(
        "Unable to complete connection. Check provider settings and try again.",
      );
    }
  }
  return (
    <details>
      <summary>Connection</summary>
      <div className="line">
        <button onClick={() => void grant("status")}>Check status</button>
        <button onClick={() => void grant("start")}>Prepare login</button>
        {state.connected && (
          <button
            onClick={() => {
              if (confirm("Disconnect this account?")) void grant("disconnect");
            }}
          >
            Disconnect
          </button>
        )}
      </div>
      {state.url && (
        <form
          onSubmit={form(
            (f) => void grant("discover", { redirect: value(f, "url") }),
          )}
        >
          <a target="_blank" rel="noopener noreferrer" href={state.url}>
            Authorize with {networks[a.network]} ↗
          </a>
          <input
            required
            name="url"
            type="password"
            placeholder="Paste the entire redirected URL"
          />
          <button>Find identities</button>
        </form>
      )}
      {state.choices?.map((c) => (
        <button
          key={c.nativeId}
          onClick={() => void grant("select", { nativeId: c.nativeId })}
        >
          Connect {c.name} · {c.nativeId}
        </button>
      ))}
      <p>{note}</p>
    </details>
  );
}
