"use client";
import { useEffect, useRef, useState } from "react";
import type { Brand } from "@veyra/contracts";
import { BrandError, deleteBrand, readBrands, useBrands } from "../use-brands";
import { BrandForm } from "./brand-form";
import { resume, stopAll, turnOff, useAutomation } from "../use-automation";
import { Agreement, AutomaticWork } from "./automatic-work";

const used = (n: number) => (n === 1 ? "1 topic" : n + " topics");

export default function BrandsPage() {
  const { brands, reload, apply } = useBrands(true);
  const { automation, reload: reloadAutomation, apply: applyAutomation } = useAutomation();
  const [open, setOpen] = useState<Brand | "new" | null>(null);
  const [agreeing, setAgreeing] = useState<Brand | null>(null);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const returning = useRef(false);

  // Closing the form removes the focused button, so focus goes to the page.
  useEffect(() => {
    const form = open !== null || agreeing !== null;
    if (!form && returning.current) heading.current?.focus();
    returning.current = form;
  }, [open, agreeing]);

  // The buttons stay enabled while deleting, because disabling one drops focus.
  function show(next: Brand | "new") {
    if (deleting) return;
    setNote("");
    setError("");
    setOpen(next);
  }
  /** One change to automatic work. The answer is the state of every brand. */
  async function change(work: () => ReturnType<typeof stopAll>, done: string, failed: string) {
    if (changing) return;
    setChanging(true);
    setNote("");
    setError("");
    try {
      applyAutomation(await work());
      setNote(done);
      heading.current?.focus();
    } catch {
      setError(failed);
      void reloadAutomation();
    } finally {
      setChanging(false);
    }
  }
  async function remove(brand: Brand) {
    if (deleting) return;
    setDeleting(true);
    setNote("");
    setError("");
    try {
      // Count again now, because topics may have changed since the page opened.
      const now = (await readBrands()).find(({ id }) => id === brand.id);
      const topics = now?.topics ?? 0;
      if (
        now &&
        !window.confirm(
          `Delete ${brand.name}? ` +
            (topics
              ? `${used(topics)} will continue without a brand.`
              : "No topic uses it.") +
            " Runs that already started keep their copy.",
        )
      )
        return;
      if (now)
        await deleteBrand(brand.id).catch((cause) => {
          if (!(cause instanceof BrandError && cause.status === 404)) throw cause;
        });
      apply((seen) => seen.filter(({ id }) => id !== brand.id));
      setNote(brand.name + " deleted.");
      heading.current?.focus();
      await Promise.all([reload(), reloadAutomation()]);
    } catch {
      setError(brand.name + " was not deleted. Try again.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className="brands-page">
      <div className="heading">
        <h1 ref={heading} tabIndex={-1}>
          Brands
        </h1>
        {open === null && agreeing === null && Array.isArray(brands) && (
          <button type="button" className="primary" onClick={() => show("new")}>
            New brand
          </button>
        )}
      </div>
      <p role="status" className="info">
        {note}
      </p>
      {error !== "" && (
        <div className="alert panel" role="alert">
          <p>{error}</p>
        </div>
      )}
      {open === null && agreeing === null && automation === "failed" && (
        <div className="alert panel" role="alert">
          <p>Automatic work could not be checked, so it may be on.</p>
          <button type="button" className="secondary" onClick={() => void reloadAutomation()}>Retry</button>
        </div>
      )}
      {open === null && agreeing === null && automation !== null && (automation === "failed" || automation.length > 0) && (
        <button type="button" className="secondary stop-all" onClick={() => void change(stopAll, "All automatic work stopped. Finished drafts stay.", "Automatic work was not stopped. Try again.")}>
          Stop all automatic work
        </button>
      )}
      {agreeing !== null ? (
        <Agreement
          key={agreeing.id}
          brand={agreeing}
          row={Array.isArray(automation) ? automation.find(({ brandId }) => brandId === agreeing.id) : undefined}
          onCancel={() => setAgreeing(null)}
          onAgreed={(rows) => {
            applyAutomation(rows);
            setNote("Automatic work is on for " + agreeing.name + ". Pick topics on their Overview.");
            setAgreeing(null);
          }}
        />
      ) : open !== null ? (
        <BrandForm
          key={open === "new" ? "new" : open.id}
          brand={open === "new" ? null : open}
          total={Array.isArray(brands) ? brands.length : 0}
          onCancel={() => {
            setOpen(null);
            void reload();
          }}
          onSaved={(brand) => {
            setOpen(null);
            setNote(brand.name + " saved.");
            apply((seen) =>
              seen.some(({ id }) => id === brand.id)
                ? seen.map((old) => (old.id === brand.id ? brand : old))
                : [...seen, brand],
            );
            void reload();
          }}
        />
      ) : brands === null ? (
        <p className="info">Loading brands…</p>
      ) : brands === "failed" ? (
        <div className="alert panel" role="alert">
          <p>Brands could not be loaded.</p>
          <button type="button" className="secondary" onClick={() => void reload()}>
            Retry
          </button>
        </div>
      ) : brands.length === 0 ? (
        <p className="empty panel">
          A brand keeps your voice, your readers and the words to avoid in one place, so every draft follows them.
        </p>
      ) : (
        <ul className="brand-list">
          {brands.map((brand) => (
            <li key={brand.id} className="panel">
              <div>
                <h2>{brand.name}</h2>
                <p className="info">
                  {brand.topics ? "Used by " + used(brand.topics) : "Not used yet"}
                </p>
                {brand.voice && <p className="brand-voice">{brand.voice}</p>}
              </div>
              <div className="brand-actions">
                <button type="button" className="secondary" aria-label={"Edit " + brand.name} onClick={() => show(brand)}>
                  Edit
                </button>
                <button type="button" className="secondary" aria-label={"Delete " + brand.name} onClick={() => void remove(brand)}>
                  Delete
                </button>
              </div>
              {Array.isArray(automation) && (
                <AutomaticWork
                  brand={brand}
                  row={automation.find(({ brandId }) => brandId === brand.id)}
                  disabled={changing}
                  onAgree={() => {
                    if (deleting) return;
                    setNote("");
                    setError("");
                    setAgreeing(brand);
                  }}
                  onOff={() => void change(() => turnOff(brand.id), "Automatic work is off for " + brand.name + ".", "Automatic work was not turned off. Try again.")}
                  onContinue={() => void change(() => resume(brand.id), "Automatic work continues for " + brand.name + ".", "Automatic work did not continue. Try again.")}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
