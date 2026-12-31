import { useCallback, useEffect, useRef, useState } from "react";
import type { Brand, BrandInput, BrandUpdate, Result } from "@veyra/contracts";

const words = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
function valid(value: Brand): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    [value.id, value.name, value.voice, value.readers, value.avoidTopics].every(
      (item) => typeof item === "string",
    ) &&
    Number.isSafeInteger(value.revision) &&
    Number.isSafeInteger(value.topics) &&
    words(value.examples) &&
    words(value.avoidWords)
  );
}

export class BrandError extends Error {
  constructor(readonly status: number) {
    super("Brand request failed");
  }
}
async function send(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch("/api/brands" + path, { cache: "no-store", ...init });
  if (!res.ok) throw new BrandError(res.status);
  const body: Result<unknown> = await res.json();
  if (body.ret !== 0) throw new BrandError(0);
  return body.data;
}
async function one(path: string, method: string, body: unknown): Promise<Brand> {
  const brand = (await send(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })) as Brand;
  if (!valid(brand)) throw new BrandError(0);
  return brand;
}
const at = (id: string) => "/" + encodeURIComponent(id);

export async function readBrands(signal?: AbortSignal): Promise<Brand[]> {
  const brands = (await send("", { signal })) as Brand[];
  if (!Array.isArray(brands) || !brands.every(valid)) throw new BrandError(0);
  return brands;
}
export const createBrand = (input: BrandInput) => one("", "POST", input);
export const saveBrand = (id: string, update: BrandUpdate) =>
  one(at(id), "PUT", update);
export const deleteBrand = (id: string) => send(at(id), { method: "DELETE" });

/** The saved brands, read each time `active` turns on. */
export function useBrands(active: boolean) {
  const [brands, setBrands] = useState<Brand[] | "failed" | null>(null);
  const controller = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    controller.current?.abort();
    const mine = (controller.current = new AbortController());
    try {
      const next = await readBrands(mine.signal);
      if (!mine.signal.aborted) setBrands(next);
    } catch {
      // What was read before stays usable.
      if (!mine.signal.aborted)
        setBrands((seen) => (Array.isArray(seen) ? seen : "failed"));
    }
  }, []);
  useEffect(() => {
    if (active) void reload();
    return () => controller.current?.abort();
  }, [active, reload]);
  /** Show a confirmed write at once, whether or not the next read succeeds. */
  const apply = useCallback((change: (brands: Brand[]) => Brand[]) => {
    setBrands((seen) => (Array.isArray(seen) ? change(seen) : seen));
  }, []);
  return { brands, reload, apply };
}
