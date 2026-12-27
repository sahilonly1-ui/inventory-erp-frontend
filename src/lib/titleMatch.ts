/**
 * Does a store page title name another model of the line than our product, by adding a model
 * number right after one of our words? "JBL Tune Buds 2" is not "JBL Tune Buds", "Fire TV Stick
 * 4K" is not "Fire TV Stick HD", "Nord 4" is not "Nord CE4", "iPhone 16e" is not "iPhone 16".
 * Specs after a number (60W, 64 GB, 108 cm), 4G/5G, "II" and "2nd Gen" don't count.
 * Same rule as the price scraper (inventory-erp-backend scraper/lib.mjs addsModelNumber).
 */
export function addsModelNumber(name: string | null | undefined, candidate: string | null | undefined): boolean {
  if (!name || !candidate) return false;
  const ROM: Record<string, string> = { ii: '2', iii: '3', iv: '4', vi: '6' };
  const prep = (x: string) => x.toLowerCase()
    .replace(/\b(\d+)\s*(st|nd|rd|th)\s*gen(eration)?\b/g, '$1')
    .replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1')
    .replace(/\b\d+(\.\d+)+\b/g, ' ')
    .replace(/\b(ii|iii|iv|vi)\b/g, m => ROM[m]);
  const nameT = prep(name).match(/[a-z0-9]+/g) || [];
  const have = new Set(nameT);
  const words = new Set(nameT.filter(t => /^[a-z]{2,}$/.test(t)));
  const cand = (prep(candidate).match(/[a-z0-9]+/g) || []).slice(0, 9);
  const UNIT = /^(gb|tb|mb|w|watts?|mah|hrs?|hours?|h|mm|cm|inch(es)?|in|ch|channels?|pcs|pc|pack|x|v|hz|kg|g|m|ft|days?|months?|years?|yrs?|mins?|db|k|mp|nits|ram|rom|gen)$/;
  for (let i = 1; i < cand.length; i++) {
    const t = cand[i];
    if (/^[45]g$/.test(t) || /^\d+[whv]$/.test(t)) continue;
    if (words.has(cand[i - 1]) && /^\d{1,3}[a-z]?$/.test(t) && !have.has(t) && !UNIT.test(cand[i + 1] || '')
      && !have.has(t + (cand[i + 1] || '')) && ![...have].some(h => h.startsWith(t) && /^[a-z]+$/.test(h.slice(t.length)))) return true;
  }
  for (const t of cand) {
    const m = t.match(/^([a-z]{3,})(\d{1,3}[a-z]?)$/);
    if (m && words.has(m[1]) && !have.has(t) && !have.has(m[2]) && !/^[45]g$/.test(m[2])) return true;
  }
  return false;
}
