import type { CatalogProduct } from '../types';

// Búsqueda en el catálogo, compartida por todas las pantallas que eligen productos.
// Con miles de productos (varias listas de proveedores), pasar cada descripción a minúsculas en
// cada tecla hacía lenta la búsqueda: el texto de cada producto se arma una sola vez.
//
// "Interpreta" lo que se escribe: sin importar tildes ni mayúsculas, en singular o plural
// ("tornillos" encuentra "TORNILLO"), y si así no aparece nada, tolera un error de tipeo por
// palabra ("amoladra" encuentra "AMOLADORA").

/** Minúsculas y sin tildes. */
export function normalizeText(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Texto de búsqueda de cada producto (descripción y código, en minúsculas y sin tildes), en el mismo orden. */
export function buildSearchIndex(products: CatalogProduct[]): string[] {
  return products.map((p) => normalizeText(`${p.description} ${p.code}`));
}

/** La raíz de una palabra para buscar: sin el plural ("tornillos" → "tornillo", "llaves" → "llave"). */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('es') && !/[aeiou]es$/.test(w.slice(-3)) && !w.endsWith('ses')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s')) return w.slice(0, -1);
  return w;
}

/** ¿`a` y `b` se diferencian en a lo sumo una letra (cambiada, de más o de menos)? */
function oneEditAway(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Productos que tienen todas las palabras buscadas, en cualquier orden ("taladro bosch" encuentra
 * "BOSCH HERRAMIENTA ELECTRICA TALADRO GBM 50-2"). Sin palabras devuelve todos (los que pasen `keep`).
 */
export function searchProducts(
  products: CatalogProduct[],
  index: string[],
  query: string,
  { limit = Infinity, keep }: { limit?: number; keep?: (p: CatalogProduct) => boolean } = {}
): CatalogProduct[] {
  const words = normalizeText(query.trim()).split(/\s+/).filter(Boolean).map(stem);
  const out: CatalogProduct[] = [];
  for (let i = 0; i < products.length && out.length < limit; i++) {
    const p = products[i];
    if (keep && !keep(p)) continue;
    if (words.every((w) => index[i].includes(w))) out.push(p);
  }
  if (out.length > 0 || words.length === 0) return out;

  // Nada exacto: probamos con un error de tipeo por palabra (solo palabras de 5 letras o más).
  const tokensOf = (i: number) => index[i].split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < products.length && out.length < limit; i++) {
    const p = products[i];
    if (keep && !keep(p)) continue;
    const tokens = tokensOf(i);
    const ok = words.every((w) =>
      index[i].includes(w) || (w.length >= 5 && tokens.some((t) => oneEditAway(w, t) || oneEditAway(w, stem(t)) || (t.length > w.length && oneEditAway(w, t.slice(0, w.length)))))
    );
    if (ok) out.push(p);
  }
  return out;
}
