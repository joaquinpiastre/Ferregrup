import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import type { CatalogProduct } from '../types';

// Filtros de productos que comparten Stock y Catálogo: stock, rango de precio, orden y proveedor.

type StockFilter = 'todos' | 'con' | 'poco' | 'sin';
type Sort = 'auto' | 'nombre' | 'precio-asc' | 'precio-desc' | 'stock-desc' | 'stock-asc';

/** "Poco stock": de 1 a esta cantidad. */
export const LOW_STOCK = 5;
const NO_SUPPLIER = '__sin_proveedor__';

// Rangos de precio rápidos (la mitad de los productos del catálogo cuesta menos de $20.000).
const PRICE_RANGES: { id: string; label: string; min?: number; max?: number }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'r1', label: 'Hasta $5.000', max: 5000 },
  { id: 'r2', label: '$5.000 a $20.000', min: 5000, max: 20000 },
  { id: 'r3', label: '$20.000 a $60.000', min: 20000, max: 60000 },
  { id: 'r4', label: '$60.000 a $200.000', min: 60000, max: 200000 },
  { id: 'r5', label: 'Más de $200.000', min: 200000 },
  { id: 'otro', label: 'Otro…' },
];

const SORTS: { id: Sort; label: string }[] = [
  { id: 'auto', label: 'Como aparece' },
  { id: 'nombre', label: 'Nombre (A a Z)' },
  { id: 'precio-asc', label: 'Precio: más barato primero' },
  { id: 'precio-desc', label: 'Precio: más caro primero' },
  { id: 'stock-desc', label: 'Más stock primero' },
  { id: 'stock-asc', label: 'Menos stock primero' },
];

/** "12.500", "12500" o "12,5" → número (vacío = sin límite). */
function parseAmount(v: string): number | undefined {
  const clean = v.replace(/[^\d,]/g, '').replace(',', '.');
  if (!clean) return undefined;
  const n = Number(clean);
  return Number.isFinite(n) ? n : undefined;
}

const chip = (active: boolean): CSSProperties => ({
  padding: '6px 12px',
  fontSize: 12,
  borderRadius: 999,
  border: `1px solid ${active ? '#FE4806' : '#333'}`,
  background: active ? '#FE4806' : '#1c1c1c',
  color: active ? '#fff' : '#ccc',
  fontWeight: active ? 700 : 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
});
const rowLabel: CSSProperties = { fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: 0.5, width: 74, flexShrink: 0 };

export interface ProductFilters {
  /** Qué productos pasan los filtros (para `searchProducts`). */
  keep: (p: CatalogProduct) => boolean;
  /** Ordena la lista ya filtrada según lo elegido. */
  sortList: (list: CatalogProduct[]) => CatalogProduct[];
  /** Hay algún filtro puesto (además de la búsqueda, que maneja cada pantalla). */
  active: boolean;
  clear: () => void;
  /** La caja de filtros; `count` = cuántos productos quedan, `extraActive` = la búsqueda tiene texto. */
  render: (opts: { count: number; loading?: boolean; extraActive?: boolean; onClearExtra?: () => void }) => ReactNode;
}

export function useProductFilters(products: CatalogProduct[]): ProductFilters {
  const [stock, setStock] = useState<StockFilter>('todos');
  const [priceRange, setPriceRange] = useState('todos');
  const [priceFrom, setPriceFrom] = useState('');
  const [priceTo, setPriceTo] = useState('');
  const [sort, setSort] = useState<Sort>('auto');
  const [supplier, setSupplier] = useState('todos');

  const sinStock = useMemo(() => products.filter((p) => p.stock <= 0).length, [products]);
  const pocoStock = useMemo(() => products.filter((p) => p.stock > 0 && p.stock <= LOW_STOCK).length, [products]);
  // Proveedores (el dato solo le llega al admin).
  const suppliers = useMemo(() => {
    const m = new Map<string, number>();
    let none = 0;
    for (const p of products) {
      if (p.supplier) m.set(p.supplier, (m.get(p.supplier) ?? 0) + 1);
      else none += 1;
    }
    return { list: Array.from(m.entries()).sort((a, b) => b[1] - a[1]), none };
  }, [products]);

  const range = PRICE_RANGES.find((r) => r.id === priceRange);
  const minPrice = priceRange === 'otro' ? parseAmount(priceFrom) : range?.min;
  const maxPrice = priceRange === 'otro' ? parseAmount(priceTo) : range?.max;

  const keep = useMemo(
    () => (p: CatalogProduct) => {
      if (stock === 'sin' && p.stock > 0) return false;
      if (stock === 'con' && p.stock <= 0) return false;
      if (stock === 'poco' && (p.stock <= 0 || p.stock > LOW_STOCK)) return false;
      if (minPrice !== undefined && p.unitPrice < minPrice) return false;
      if (maxPrice !== undefined && p.unitPrice > maxPrice) return false;
      if (supplier === NO_SUPPLIER && p.supplier) return false;
      if (supplier !== 'todos' && supplier !== NO_SUPPLIER && (p.supplier ?? '') !== supplier) return false;
      return true;
    },
    [stock, minPrice, maxPrice, supplier]
  );

  const sortList = useMemo(
    () => (list: CatalogProduct[]) => {
      if (sort === 'auto') return list;
      const sorted = list.slice();
      const byName = (a: CatalogProduct, b: CatalogProduct) => a.description.localeCompare(b.description, 'es');
      if (sort === 'nombre') sorted.sort(byName);
      if (sort === 'precio-asc') sorted.sort((a, b) => a.unitPrice - b.unitPrice || byName(a, b));
      if (sort === 'precio-desc') sorted.sort((a, b) => b.unitPrice - a.unitPrice || byName(a, b));
      if (sort === 'stock-desc') sorted.sort((a, b) => b.stock - a.stock || byName(a, b));
      if (sort === 'stock-asc') sorted.sort((a, b) => a.stock - b.stock || byName(a, b));
      return sorted;
    },
    [sort]
  );

  const active = stock !== 'todos' || priceRange !== 'todos' || sort !== 'auto' || supplier !== 'todos';
  function clear() {
    setStock('todos');
    setPriceRange('todos');
    setPriceFrom('');
    setPriceTo('');
    setSort('auto');
    setSupplier('todos');
  }

  const STOCK_FILTERS: { id: StockFilter; label: string }[] = [
    { id: 'todos', label: 'Todos' },
    { id: 'con', label: `Con stock (${products.length - sinStock})` },
    { id: 'poco', label: `Poco stock, 1 a ${LOW_STOCK} (${pocoStock})` },
    { id: 'sin', label: `Sin stock (${sinStock})` },
  ];

  function render({ count, loading, extraActive, onClearExtra }: { count: number; loading?: boolean; extraActive?: boolean; onClearExtra?: () => void }) {
    const anything = active || !!extraActive;
    return (
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={rowLabel}>Stock</span>
          {STOCK_FILTERS.map((f) => (
            <button key={f.id} type="button" style={chip(stock === f.id)} onClick={() => setStock(f.id)}>{f.label}</button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={rowLabel}>Precio</span>
          {PRICE_RANGES.map((r) => (
            <button key={r.id} type="button" style={chip(priceRange === r.id)} onClick={() => setPriceRange(r.id)}>{r.label}</button>
          ))}
          {priceRange === 'otro' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input className="input-field" style={{ width: 110, padding: '5px 8px' }} inputMode="numeric" placeholder="Desde $" value={priceFrom} onChange={(e) => setPriceFrom(e.target.value)} aria-label="Precio desde" />
              <span style={{ color: '#888', fontSize: 12 }}>a</span>
              <input className="input-field" style={{ width: 110, padding: '5px 8px' }} inputMode="numeric" placeholder="Hasta $" value={priceTo} onChange={(e) => setPriceTo(e.target.value)} aria-label="Precio hasta" />
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={rowLabel}>Ordenar</span>
          <select className="input-field" style={{ width: 'auto', padding: '6px 10px' }} value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Ordenar">
            {SORTS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          {suppliers.list.length > 1 && (
            <>
              <span style={{ ...rowLabel, width: 'auto', marginLeft: 6 }}>Proveedor</span>
              <select className="input-field" style={{ width: 'auto', padding: '6px 10px' }} value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="Proveedor">
                <option value="todos">Todos</option>
                {suppliers.list.map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
                {suppliers.none > 0 && <option value={NO_SUPPLIER}>Sin proveedor ({suppliers.none})</option>}
              </select>
            </>
          )}
          <span style={{ flex: 1 }} />
          {anything && (
            <button
              type="button"
              className="btn-secondary"
              style={{ padding: '6px 12px', fontSize: 12 }}
              onClick={() => {
                clear();
                onClearExtra?.();
              }}
            >
              <RotateCcw size={13} /> Limpiar filtros
            </button>
          )}
        </div>
        {!loading && (
          <div style={{ fontSize: 13, color: '#bbb' }}>
            <strong style={{ color: '#fff' }}>{count.toLocaleString('es-AR')}</strong> producto{count !== 1 ? 's' : ''}
            {anything ? ' con estos filtros' : ' en total'}
          </div>
        )}
      </div>
    );
  }

  return { keep, sortList, active, clear, render };
}
