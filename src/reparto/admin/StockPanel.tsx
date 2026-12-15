import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Boxes, Check, PackagePlus, Pencil, RotateCcw, Search, X } from 'lucide-react';
import { adjustStock, fetchCatalog } from '../api';
import type { CatalogProduct } from '../types';
import { buildSearchIndex, searchProducts } from '../shared/catalogSearch';

interface Props {
  token: string;
  /** Solo para mirar (vendedor): sin los botones de ingreso/corrección. */
  readOnly?: boolean;
}

const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
const fmtPrice = (n: number) => money.format(n);

type Filter = 'todos' | 'con' | 'poco' | 'sin';
type EditMode = 'add' | 'set';
type Sort = 'auto' | 'nombre' | 'precio-asc' | 'precio-desc' | 'stock-desc' | 'stock-asc';

/** "Poco stock": de 1 a esta cantidad. */
const LOW_STOCK = 5;

// Rangos de precio rápidos (pensados para el catálogo: la mitad de los productos cuesta menos de $20.000).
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

const chip = (active: boolean): React.CSSProperties => ({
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

const ROW_LIMIT = 200;

export default function StockPanel({ token, readOnly = false }: Props) {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('todos');
  const [priceRange, setPriceRange] = useState('todos');
  const [priceFrom, setPriceFrom] = useState('');
  const [priceTo, setPriceTo] = useState('');
  const [sort, setSort] = useState<Sort>('auto');
  const [supplier, setSupplier] = useState('todos');
  const [editing, setEditing] = useState<{ code: string; mode: EditMode } | null>(null);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchCatalog(token).then((p) => { setProducts(p); setLoading(false); }).catch(() => setLoading(false));
  }, [token]);

  const sinStock = useMemo(() => products.filter((p) => p.stock <= 0).length, [products]);
  const pocoStock = useMemo(() => products.filter((p) => p.stock > 0 && p.stock <= LOW_STOCK).length, [products]);
  // Proveedores (solo le llegan al admin).
  const suppliers = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of products) if (p.supplier) m.set(p.supplier, (m.get(p.supplier) ?? 0) + 1);
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [products]);

  // Rango de precio elegido (rápido u "Otro" con desde/hasta).
  const range = PRICE_RANGES.find((r) => r.id === priceRange);
  const minPrice = priceRange === 'otro' ? parseAmount(priceFrom) : range?.min;
  const maxPrice = priceRange === 'otro' ? parseAmount(priceTo) : range?.max;

  const searchIndex = useMemo(() => buildSearchIndex(products), [products]);
  // La lista se actualiza "atrás" de lo que se escribe, así el cuadro de búsqueda no se traba.
  const deferredSearch = useDeferredValue(search);
  const matches = useMemo(() => {
    const keep = (p: CatalogProduct) => {
      if (filter === 'sin' && p.stock > 0) return false;
      if (filter === 'con' && p.stock <= 0) return false;
      if (filter === 'poco' && (p.stock <= 0 || p.stock > LOW_STOCK)) return false;
      if (minPrice !== undefined && p.unitPrice < minPrice) return false;
      if (maxPrice !== undefined && p.unitPrice > maxPrice) return false;
      if (supplier !== 'todos' && (p.supplier ?? '') !== supplier) return false;
      return true;
    };
    const list = searchProducts(products, searchIndex, deferredSearch, { keep });
    if (sort === 'auto') return list;
    const sorted = list.slice();
    const byName = (a: CatalogProduct, b: CatalogProduct) => a.description.localeCompare(b.description, 'es');
    if (sort === 'nombre') sorted.sort(byName);
    if (sort === 'precio-asc') sorted.sort((a, b) => a.unitPrice - b.unitPrice || byName(a, b));
    if (sort === 'precio-desc') sorted.sort((a, b) => b.unitPrice - a.unitPrice || byName(a, b));
    if (sort === 'stock-desc') sorted.sort((a, b) => b.stock - a.stock || byName(a, b));
    if (sort === 'stock-asc') sorted.sort((a, b) => a.stock - b.stock || byName(a, b));
    return sorted;
  }, [products, searchIndex, deferredSearch, filter, minPrice, maxPrice, supplier, sort]);
  const visible = matches.slice(0, ROW_LIMIT);
  const anyFilter = search.trim() !== '' || filter !== 'todos' || priceRange !== 'todos' || sort !== 'auto' || supplier !== 'todos';

  function clearFilters() {
    setSearch('');
    setFilter('todos');
    setPriceRange('todos');
    setPriceFrom('');
    setPriceTo('');
    setSort('auto');
    setSupplier('todos');
  }

  function startEdit(code: string, mode: EditMode) {
    setEditing({ code, mode });
    setValue('');
    setError('');
  }

  function cancelEdit() {
    setEditing(null);
    setError('');
  }

  async function confirmEdit() {
    if (!editing || saving) return;
    const quantity = parseInt(value, 10);
    if (!Number.isFinite(quantity)) {
      setError('Ingresá un número entero.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const result = await adjustStock(token, editing.code, { mode: editing.mode, quantity });
      setProducts((prev) => prev.map((p) => (p.code === editing.code ? { ...p, stock: result.stock } : p)));
      setEditing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar el stock.');
    } finally {
      setSaving(false);
    }
  }

  const FILTERS: { id: Filter; label: string }[] = [
    { id: 'todos', label: 'Todos' },
    { id: 'con', label: `Con stock (${products.length - sinStock})` },
    { id: 'poco', label: `Poco stock, 1 a ${LOW_STOCK} (${pocoStock})` },
    { id: 'sin', label: `Sin stock (${sinStock})` },
  ];
  const rowLabel: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: 0.5, width: 74, flexShrink: 0 };

  return (
    <div>
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16 }}>
        <Boxes size={22} color="#FE4806" />
        <div>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#fff' }}>{products.length - sinStock} de {products.length}</div>
          <div style={{ fontSize: 12, color: '#888' }}>productos con stock · {sinStock} sin stock</div>
        </div>
      </div>

      <div style={{ position: 'relative', marginBottom: 10 }}>
        <Search size={14} color="#666" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
        <input className="input-field" style={{ paddingLeft: 32 }} placeholder="Buscar producto por código o descripción..." value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={rowLabel}>Stock</span>
          {FILTERS.map((f) => (
            <button key={f.id} type="button" style={chip(filter === f.id)} onClick={() => setFilter(f.id)}>{f.label}</button>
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
          {suppliers.length > 1 && (
            <>
              <span style={{ ...rowLabel, width: 'auto', marginLeft: 6 }}>Proveedor</span>
              <select className="input-field" style={{ width: 'auto', padding: '6px 10px' }} value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="Proveedor">
                <option value="todos">Todos</option>
                {suppliers.map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
              </select>
            </>
          )}
          <span style={{ flex: 1 }} />
          {anyFilter && (
            <button type="button" className="btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={clearFilters}>
              <RotateCcw size={13} /> Limpiar filtros
            </button>
          )}
        </div>
        {!loading && (
          <div style={{ fontSize: 13, color: '#bbb' }}>
            <strong style={{ color: '#fff' }}>{matches.length.toLocaleString('es-AR')}</strong> producto{matches.length !== 1 ? 's' : ''}
            {anyFilter ? ' con estos filtros' : ' en total'}
          </div>
        )}
      </div>

      {error && <div style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{error}</div>}

      {loading ? (
        <p style={{ color: '#666', fontSize: 14 }}>Cargando stock...</p>
      ) : visible.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>No hay productos que coincidan.</p>
      ) : (
        <div className="card table-wrap" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Código</th>
                <th>Descripción</th>
                <th style={{ textAlign: 'right' }}>Precio</th>
                <th style={{ textAlign: 'right' }}>Stock</th>
                {!readOnly && <th style={{ textAlign: 'right' }}>Ajustar</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => {
                const isEditing = editing?.code === p.code;
                return (
                  <tr key={p.code}>
                    <td style={{ fontFamily: 'monospace', color: '#888' }}>{p.code}</td>
                    <td style={{ color: '#fff' }}>{p.description}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap', color: '#ddd' }}>{fmtPrice(p.unitPrice)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {p.stock <= 0 ? <span className="badge badge-red">{p.stock < 0 ? `Sin stock (${p.stock})` : 'Sin stock'}</span> : <strong style={{ color: '#4ade80' }}>{p.stock}</strong>}
                    </td>
                    {!readOnly && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {isEditing ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <input
                            className="input-field"
                            style={{ width: 90, padding: '4px 8px' }}
                            inputMode="numeric"
                            autoFocus
                            placeholder={editing.mode === 'add' ? '+ / -' : 'nuevo stock'}
                            value={value}
                            onChange={(e) => setValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void confirmEdit();
                              if (e.key === 'Escape') cancelEdit();
                            }}
                          />
                          <button className="btn-primary" style={{ padding: '4px 8px' }} onClick={() => void confirmEdit()} disabled={saving}><Check size={13} /></button>
                          <button className="btn-secondary" style={{ padding: '4px 8px' }} onClick={cancelEdit} disabled={saving}><X size={13} /></button>
                        </span>
                      ) : (
                        <span style={{ display: 'inline-flex', gap: 6 }}>
                          <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => startEdit(p.code, 'add')}>
                            <PackagePlus size={13} /> Ingreso
                          </button>
                          <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => startEdit(p.code, 'set')}>
                            <Pencil size={13} /> Corregir
                          </button>
                        </span>
                      )}
                    </td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {matches.length > visible.length && (
            <div style={{ padding: '10px 14px', color: '#666', fontSize: 12, borderTop: '1px solid #2d2d2d' }}>
              Mostrando {visible.length} de {matches.length.toLocaleString('es-AR')} — buscá o filtrá para ver otros.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
