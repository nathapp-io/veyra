import { randomUUID } from "node:crypto";
import type { Brand, BrandInput, BrandProfile, BrandUpdate, Topic } from "@veyra/contracts";
import { BRAND_LIMITS, brandNameKey, guideOf, type BrandConflict, type BrandStore } from "./brand-profile";

const copy = (brand: BrandProfile): BrandProfile =>
  ({ id: brand.id, name: brand.name, revision: brand.revision, ...guideOf(brand) });

/** Brands of the memory store. The topics stay where they are and are only read or unlinked. */
export class MemoryBrands implements BrandStore {
  constructor(
    /** Oldest first, shared with the backup. */
    readonly brands: BrandProfile[],
    private readonly topics: readonly { topic: Topic }[],
  ) {}

  has(id: string): boolean {
    return this.find(id) !== undefined;
  }
  private find(id: string) {
    return this.brands.find(brand => brand.id === id.toLowerCase());
  }
  private view(brand: BrandProfile): Brand {
    return { ...copy(brand), topics: this.topics.filter(({ topic }) => topic.brandId === brand.id).length };
  }
  async listBrands() {
    return this.brands.map(brand => this.view(brand));
  }
  async readBrand(id: string) {
    const brand = this.find(id);
    return brand ? copy(brand) : null;
  }
  async createBrand(input: BrandInput): Promise<Brand | BrandConflict> {
    const key = brandNameKey(input.name);
    if (this.brands.length >= BRAND_LIMITS.brands || this.brands.some(brand => brandNameKey(brand.name) === key))
      return { conflict: true };
    const brand = { id: randomUUID(), name: input.name, revision: 1, ...guideOf(input) };
    this.brands.push(brand);
    return this.view(brand);
  }
  async saveBrand(id: string, update: BrandUpdate): Promise<Brand | BrandConflict | null> {
    const index = this.brands.findIndex(brand => brand.id === id.toLowerCase());
    const brand = this.brands[index];
    if (!brand) return null;
    if (brand.revision !== update.revision) return { conflict: true };
    const saved = { id: brand.id, name: brand.name, revision: brand.revision + 1, ...guideOf(update) };
    this.brands[index] = saved;
    return this.view(saved);
  }
  async deleteBrand(id: string) {
    const index = this.brands.findIndex(brand => brand.id === id.toLowerCase());
    if (index === -1) return false;
    const [brand] = this.brands.splice(index, 1);
    for (const record of this.topics) {
      if (record.topic.brandId !== brand!.id) continue;
      const { brandId: _, ...rest } = record.topic;
      record.topic = rest;
    }
    return true;
  }
}
