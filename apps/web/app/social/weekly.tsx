import { useState } from "react";
import type { Account, Delivery } from "@veyra/contracts";
import { editorialPrompt, monday, weeklyBrief } from "./performance";
import { label, local, type Ask } from "./shared";

type Card = ReturnType<typeof weeklyBrief>["cards"][number];
const day = 86_400_000;
function shift(week: string, days: number) {
  return new Date(Date.parse(week) + days * day).toISOString().slice(0, 10);
}
function Evidence({
  samples,
  links = false,
}: {
  samples: Card["samples"];
  links?: boolean;
}) {
  return (
    <div className="hook-pair">
      {samples.map((s) => (
        <div className="hook-sample" key={s.hook}>
          <b>
            {s.hook} · {s.n} {s.n === 1 ? "post" : "posts"}
          </b>
          {s.median !== undefined && s.range && (
            <>
              <strong>{s.median.toFixed(2)}</strong>
              <span>
                Observed range {s.range[0].toFixed(2)}–{s.range[1].toFixed(2)}
              </span>
              {s.completion && (
                <span>
                  Median completion {s.completion.median.toFixed(1)}% ·{" "}
                  {s.completion.n} videos
                </span>
              )}
              {links &&
                s.example &&
                (s.example.url ? (
                  <a href={s.example.url} target="_blank" rel="noreferrer">
                    {s.example.title} ↗
                  </a>
                ) : (
                  <span>{s.example.title}</span>
                ))}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
function Finding({
  card,
  hours,
  ask,
  ready,
}: {
  card: Card;
  hours: 24 | 168;
  ask: Ask;
  ready: number;
}) {
  const { account, format, definition, samples, lead, reason, review } = card;
  const prompt = editorialPrompt(card, hours);
  const summary =
    reason === "sparse"
      ? "Collect at least three posts with each opening before comparing them."
      : reason === "tied"
        ? "Both openings have the same median at this precision."
        : "Removing one post can erase or reverse the difference. Collect more examples.";
  return (
    <article className="box">
      <div className="line">
        <h3>{label(account)}</h3>
        <span className="pill">{account.brand}</span>
      </div>
      <b>
        {format} · {definition} per 100 views
      </b>
      {reason === "sparse" ? (
        <p>{samples.map((s) => s.hook + " (" + s.n + ")").join(" · ")}</p>
      ) : (
        <Evidence samples={samples} links />
      )}
      {lead && prompt ? (
        <>
          <div className="comparison">
            <b>Test a {lead.toLowerCase()} opening</b>
            <p>
              It had the higher median. Pair it with a{" "}
              {lead === "Question" ? "statement" : "question"} on a similar
              topic. Keep the format and posting time similar, then compare the
              first {hours} hours.
            </p>
            {card.tradeoff && (
              <p>
                Video completion favored the other opening. Track both measures
                before choosing an opening.
              </p>
            )}
            <p>
              The direction holds when any one post is removed. Topic and timing
              could still explain the difference.
            </p>
            <button onClick={() => ask(prompt)}>Preview AI brief</button>
          </div>
          <div className="brief-review">
            <b>Review week</b>
            {review.state === "pending" ? (
              <p>
                Check back after{" "}
                {local(new Date(ready).toISOString()).replace("T", " ")} MYT,
                when all measurement windows have closed.
              </p>
            ) : review.state === "insufficient" ? (
              <p>
                Too few comparable posts for a review.{" "}
                {review.samples
                  ?.map((s) => s.hook + " (" + s.n + ")")
                  .join(" · ")}
              </p>
            ) : (
              <>
                <p>
                  {review.state === "repeated"
                    ? "The same opening had the higher median this week."
                    : review.state === "reversed"
                      ? "The other opening had the higher median this week. Revisit the idea before repeating it."
                      : "This week’s results were tied or sensitive to one post."}
                </p>
                {review.samples && <Evidence samples={review.samples} />}
              </>
            )}
          </div>
        </>
      ) : (
        <p>{summary}</p>
      )}
    </article>
  );
}

export function Weekly({
  accounts,
  posts,
  ask,
  now,
}: {
  accounts: Account[];
  posts: Delivery[];
  ask: Ask;
  now: number;
}) {
  const [selected, select] = useState("");
  const [hours, choose] = useState<24 | 168>(24);
  const current = monday(new Date(now).toISOString());
  const week = selected || current;
  const next = shift(current, 7);
  const result = weeklyBrief(accounts, posts, hours, week, now);
  return (
    <section className="weekly">
      <div className="line title">
        <h2>Weekly editorial brief</h2>
        <div className="line">
          {([24, 168] as const).map((h) => (
            <button
              key={h}
              aria-pressed={hours === h}
              onClick={() => choose(h)}
            >
              {h === 24 ? "24 hours" : "7 days"}
            </button>
          ))}
        </div>
      </div>
      <div className="line">
        <button
          aria-label="Previous week"
          disabled={week <= "1970-01-05"}
          onClick={() => select(shift(week, -7))}
        >
          ←
        </button>
        <label>
          Week starting{" "}
          <input
            aria-label="Brief week"
            type="date"
            value={week}
            max={next}
            min="1970-01-05"
            onChange={(e) => {
              const date = e.target.value;
              if (date && e.target.validity.valid)
                select(monday(date + "T00:00:00+08:00"));
            }}
          />
        </label>
        <button
          aria-label="Next week"
          disabled={week >= next}
          onClick={() => select(shift(week, 7))}
        >
          →
        </button>
        <button onClick={() => select("")}>This week</button>
      </div>
      <p>
        {week > current ? "Preview for next week. " : ""}Based on organic posts
        published {result.from} through {shift(week, -1)} MYT. Only measurements
        saved before the selected Monday count. The review week stays separate.
      </p>
      <p>
        {result.used} of {result.considered} posts qualify. Medians use each
        post’s interaction rate. Ranges show the lowest and highest rates
        observed.
      </p>
      {result.exclusions.length > 0 && (
        <details>
          <summary>Excluded posts · {result.considered - result.used}</summary>
          <ul>
            {result.exclusions.map((item) => (
              <li key={item.reason}>
                {item.reason} · {item.count}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!result.cards.length && (
        <div className="box">
          <b>No eligible openings yet</b>
          <p>
            In Analytics, save completed windows with views, organic promotion,
            format, interaction definition and a question or statement opening.
            Next week’s preview can include measurements saved this week.
          </p>
        </div>
      )}
      {result.cards.map((card) => (
        <Finding
          key={JSON.stringify([card.account.id, card.format, card.definition])}
          card={card}
          hours={hours}
          ask={ask}
          ready={result.ready}
        />
      ))}
    </section>
  );
}
