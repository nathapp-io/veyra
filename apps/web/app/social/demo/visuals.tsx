import type { Network } from "@veyra/contracts";
import { networks } from "../shared";
import { platforms, totals, type Simulation } from "./simulation";

const paths = {
  Publish: "M14 5l5 5M4 20l5-1L21 7l-5-5L4 14z",
  Analytics: "M4 19V11M12 19V4M20 19v-6",
  Comments: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z",
  Accounts:
    "M16 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a4 4 0 0 1 0 7m1 4q4 1 4 6",
  "Go live checklist":
    "M10 6h11M10 12h11M10 18h11M2 6l2 2 3-4M2 12l2 2 3-4M2 18l2 2 3-4",
  clock: "M12 7v5l4 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  reset: "M3 5v6h6M3 11a9 9 0 1 1 2 7",
  send: "M21 3 3 10l8 3 3 8zM11 13 21 3",
  star: "M10 4l2.5 7L19 13.5l-6.5 2.2L10 22l-2.4-6.3L1 13.5 7.6 11zM19 2v6m-3-3h6",
  check: "M5 12l5 5L20 6",
  sample: "M5 4h14v16H5zM9 9h6m-6 4h6m-6 4h3",
};
export function Glyph({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="icon" aria-hidden="true" viewBox="0 0 24 24">
      <path d={paths[name]} />
    </svg>
  );
}
export function Platform({ network }: { network: Network }) {
  return (
    <span className={"network-mark " + network} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="currentColor">
        {
          {
            instagram: (
              <g stroke="currentColor" fill="none" strokeWidth="2.2">
                <rect x="3" y="3" width="18" height="18" rx="5" />
                <circle cx="12" cy="12" r="4" />
                <circle cx="17.6" cy="6.6" r=".6" />
              </g>
            ),
            facebook: (
              <path d="M14 23V13h3.4l.6-4h-4V7c0-1.4.4-2 2-2h2V1.5Q17 1 15 1C11 1 9.7 3 9.7 7v2H6v4h3.7v10z" />
            ),
            x: (
              <path
                d="M2 2h6.4l5 7 6-7H22l-7.5 8.6L22 22h-6.4l-5.5-8L3 22H.5L9 12.4zm3.3 1.8L16.6 20h2L7.4 3.8z"
                fillRule="evenodd"
              />
            ),
            tiktok: (
              <path d="M13 2h3a6 6 0 0 0 5 5v3a9 9 0 0 1-5-1.6V16a6.5 6.5 0 1 1-7-6.5v3.4a3.1 3.1 0 1 0 4 3z" />
            ),
          }[network]
        }
      </svg>
    </span>
  );
}
export function SampleChart({
  board,
  open,
}: {
  board: Simulation;
  open: () => void;
}) {
  const data = platforms.map((network) => ({
    network,
    ...totals(
      board.posts.filter(
        (p) => p.sample && board.accounts[p.account - 1].network === network,
      ),
      board.now,
      24,
    ),
  }));
  const max = Math.max(1, ...data.map((d) => d.views));
  return (
    <section className="box sample-chart">
      <div className="pair">
        <h2>Sample performance</h2>
        <button className="plain" onClick={open}>
          Analytics ↗
        </button>
      </div>
      <p>Views in the first 24 hours · 96 sample posts</p>
      {data.map((d) => (
        <div className="sample-row" key={d.network}>
          <Platform network={d.network} />
          <b>{networks[d.network]}</b>
          <div className="track">
            <div
              data-network={d.network}
              style={{ width: (d.views / max) * 100 + "%" }}
            />
          </div>
          <span>{d.views.toLocaleString("en-US")}</span>
        </div>
      ))}
    </section>
  );
}
