import { useEffect, useState } from "react";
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
import { languageChoices } from "./languages";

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
      <Setup board={b} accounts={accounts} secret={secret} />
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
                <select name="language" aria-label="Language">
                  {languageChoices().map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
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
          <select
            aria-label={"Language for " + a.name + " on " + networks[a.network]}
            value={a.language}
            onChange={(e) =>
              save({ op: "language", id: a.id, language: e.target.value })
            }
          >
            {languageChoices(a.language).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          <button onClick={() => save({ op: "toggle", id: a.id })}>
            {a.paused ? "Resume account" : "Pause account"}
          </button>
          {!offline && secret && b.durable && a.network !== "tiktok" && (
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

const offline = process.env.NEXT_PUBLIC_VEYRA_OFFLINE_STAGE === "1";

function Setup({
  board,
  accounts,
  secret,
}: {
  board: SocialView;
  accounts: Account[];
  secret: string;
}) {
  // Undefined follows the first-visit default, so it closes with the first account.
  const [choice, show] = useState<boolean>();
  const first = !board.accounts.length;
  const open = choice ?? first;
  const [id, pick] = useState("");
  const [step, next] = useState(1);
  useEffect(() => {
    if (new URLSearchParams(location.search).get("setup") === "1")
      show(first ? undefined : true);
  }, []);
  const account = accounts.find((a) => a.id === id);
  const ready = board.durable && !!secret && !offline && !board.live;
  return (
    <section className="box">
      <div className="line">
        <button
          aria-expanded={open}
          onClick={() => show(open ? false : first ? undefined : true)}
        >
          Guided setup
        </button>
        {offline && <b>Offline stage · Synthetic accounts only</b>}
      </div>
      {open && first && (
        <>
          <h2>Set up your first account</h2>
          <p>
            An account here is a planning profile. Adding one does not connect
            to the network or post anything.
          </p>
          <ol>
            <li>Create a brand below.</li>
            <li>Add an account to that brand.</li>
          </ol>
          <p>Keep passwords and tokens out of profile fields.</p>
          <a href="/social/demo" target="_blank" rel="noopener">
            Try the demo first
          </a>
        </>
      )}
      {open && !first && (
        <>
          <h2>Set up a destination · Step {account ? step : 1} of 3</h2>
          {(!account || step === 1) && (
            <>
              <p>
                Use the forms below to create a brand and a manual destination
                first. Keep passwords and tokens out of profile fields. Select
                the saved account to continue.
              </p>
              <select
                aria-label="Setup destination"
                value={account?.id ?? ""}
                onChange={(e) => {
                  pick(e.target.value);
                  next(1);
                }}
              >
                <option value="">Choose a saved destination</option>
                {accounts.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.brand} · {label(a)}
                  </option>
                ))}
              </select>
              <button disabled={!account} onClick={() => next(2)}>
                Review requirements
              </button>
            </>
          )}
          {account && step > 1 && (
            <>
              <b>
                {account.brand} · {label(account)}
              </b>
              {step === 2 ? (
                <>
                  <p>
                    {
                      {
                        facebook:
                          "Verify your Page and publishing permissions.",
                        instagram:
                          "Use a professional account and confirm its identity.",
                        x: "Review app permissions and billing limits before any provider reads.",
                        tiktok:
                          "TikTok delivery is manual. Review each caption and media file before posting in the native app.",
                      }[account.network]
                    }
                  </p>
                  {account.network !== "tiktok" && (
                    <p>
                      For OAuth, use an owner-protected PostgreSQL installation
                      with a private grant vault, provider app and approved
                      redirect address. Disable publishing, sync and renewal
                      during initial setup. Verify the expected numeric identity
                      before accepting a connection.
                    </p>
                  )}
                  <button onClick={() => next(3)}>
                    Review connection options
                  </button>
                </>
              ) : (
                <>
                  {account.network === "tiktok" ? (
                    <p>
                      Manual handoff only. Use Posts to save a draft and
                      schedule a reminder.
                    </p>
                  ) : !ready ? (
                    <p>
                      {offline
                        ? "Connections are disabled on this synthetic stage."
                        : board.live
                          ? "Disable live delivery before guided setup."
                          : "Use an owner-protected PostgreSQL installation for connections."}{" "}
                      You can still use manual reminders.
                    </p>
                  ) : (
                    <>
                      <p>
                        Prepare login only after authorization for this
                        provider. Opening the provider page and submitting its
                        redirect contact the provider. Compare the identity with
                        your intended destination before choosing Connect.
                      </p>
                      <Connection
                        key={account.id}
                        a={account}
                        secret={secret}
                      />
                    </>
                  )}
                  <p>
                    Check the destination and verify identity separately. A
                    connection does not approve publishing or replies.
                  </p>
                  <button
                    onClick={() => {
                      pick("");
                      next(1);
                      show(false);
                    }}
                  >
                    Finish setup review
                  </button>
                </>
              )}
              <button onClick={() => next(step - 1)}>Previous step</button>
            </>
          )}
        </>
      )}
    </section>
  );
}
