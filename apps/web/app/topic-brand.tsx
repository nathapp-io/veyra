"use client";
import { useEffect, useRef, useState } from "react";
import type { Brand, Result, Topic } from "@veyra/contracts";

export function BrandSelect({
  id,
  brands,
  value,
  disabled,
  describedBy,
  onChange,
}: {
  id: string;
  brands: Brand[];
  value: string;
  disabled: boolean;
  describedBy?: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>Brand</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">No brand</option>
        {brands.map((brand) => (
          <option key={brand.id} value={brand.id}>
            {brand.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A topic's brand on its Overview. A choice saves at once. */
export function TopicBrand({
  topic,
  brands,
  archived,
  disabled,
  onSaved,
  onReload,
}: {
  topic: Topic;
  brands: Brand[] | "failed" | null;
  archived: boolean;
  disabled: boolean;
  onSaved: (topic: Topic) => void;
  onReload: () => Promise<void>;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const select = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function choose(brandId: string) {
    setSaving(brandId);
    setError("");
    try {
      const res = await fetch("/api/topics/" + encodeURIComponent(topic.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId: brandId || null }),
      });
      if (!res.ok) throw res.status;
      const body: Result<Topic> = await res.json();
      if (body.ret !== 0 || body.data?.id !== topic.id) throw 0;
      onSaved(body.data);
    } catch (status) {
      if (!mounted.current) return;
      setError(
        status === 409
          ? "That brand was deleted. Choose another one."
          : "The brand was not saved. Try again.",
      );
      if (status === 409) await onReload();
    } finally {
      if (mounted.current) setSaving(null);
    }
  }
  // The control is disabled while it saves, which drops keyboard focus.
  const wasSaving = useRef(false);
  useEffect(() => {
    if (wasSaving.current && saving === null && document.activeElement === document.body)
      select.current?.querySelector("select")?.focus();
    wasSaving.current = saving !== null;
  }, [saving]);

  if (brands === null) return null;
  if (brands === "failed")
    return topic.brandId ? (
      <div className="topic-brand-choice">
        <p className="info">Could not check this topic&apos;s brand.</p>
        {!archived && (
          <button type="button" className="secondary" onClick={() => void onReload()}>
            Retry brand
          </button>
        )}
      </div>
    ) : null;
  if (brands.length === 0) return null;
  if (archived) {
    const brand = brands.find(({ id }) => id === topic.brandId);
    return brand ? <p className="info">Brand: {brand.name}</p> : null;
  }
  const known = brands.some(({ id }) => id === topic.brandId);
  return (
    <div className="topic-brand-choice" ref={select}>
      <BrandSelect
        id="topic-brand"
        brands={brands}
        value={saving ?? (known ? topic.brandId! : "")}
        disabled={disabled || saving !== null}
        describedBy="topic-brand-hint"
        onChange={(id) => void choose(id)}
      />
      <p className="info" id="topic-brand-hint">
        {saving === null ? "Applies to the next draft run." : "Saving…"}
      </p>
      {error !== "" && <p role="alert">{error}</p>}
    </div>
  );
}
