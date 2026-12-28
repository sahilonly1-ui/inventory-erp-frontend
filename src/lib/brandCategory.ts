/**
 * Linked Brand and Category filters: once a brand is picked, only the categories that brand has
 * products in are offered, and the other way round.
 *
 * `pairs` are the brand + category combinations in use. While they are not loaded (null), or when
 * nothing is picked on the other side, everything is offered.
 */
export interface BrandCategoryPair { brand: string | null; categoryId: string | null }

/** The option meaning "no brand" / "no category" in Product Master. */
export const BLANK = '__blank__';

// Brand names are compared without case and stray spaces: old rows carry variants of one name.
const brandKey = (b: string | null | undefined) =>
  (b ?? '').replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase() || BLANK;
const catKey = (c: string | null | undefined) => c || BLANK;

/** Test for the category options, given the picked brands (none = all categories). */
export function categoriesOf(pairs: BrandCategoryPair[] | null, brands: string[]): (categoryId: string) => boolean {
  if (!pairs || !brands.length) return () => true;
  const want = new Set(brands.map(brandKey));
  const ok = new Set(pairs.filter(p => want.has(brandKey(p.brand))).map(p => catKey(p.categoryId)));
  return id => ok.has(catKey(id));
}

/** Test for the brand options, given the picked categories (none = all brands). */
export function brandsOf(pairs: BrandCategoryPair[] | null, categoryIds: string[]): (brand: string) => boolean {
  if (!pairs || !categoryIds.length) return () => true;
  const want = new Set(categoryIds.map(catKey));
  const ok = new Set(pairs.filter(p => want.has(catKey(p.categoryId))).map(p => brandKey(p.brand)));
  return b => ok.has(brandKey(b));
}
