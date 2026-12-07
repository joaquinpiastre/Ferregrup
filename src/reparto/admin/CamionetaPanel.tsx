import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, Check, PackageMinus, Plus, Search, Truck, Undo2, X } from 'lucide-react';
import { fetchCatalog, fetchVan, fetchVans, moveVanStock } from '../api';
import type { CatalogProduct, VanItem, VanMovement, VanMovementKind, VanSummary } from '../types';
import { buildSearchIndex, searchProducts } from '../shared/catalogSearch';

// Camionetas: cada vendedor/repartidor tiene la suya. El admin la carga desde el depósito, la
// descarga o da de baja muestras. Lo que el vendedor vende y está en su camioneta se descuenta de
// ahí (no del depósito). Con `mine`, el vendedor ve solo la suya, sin poder moverla.

interface Props {
  token: string;
  /** Vista del vendedor/repartidor: su camioneta, solo para mirar. */
  mine?: boolean;
}

const KIND_LABEL: Record<VanMovementKind, string> = {
  carga: 'Carga',
  devolucion: 'Devolución',
  muestra: 'Muestra',
  venta: 'Venta',
  anulacion: 'Venta anulada',
};

const KIND_BADGE: Record<VanMovementKind, string> = {
  carga: 'badge-green',
  devolucion: 'badge-blue',
  muestra: 'badge-red',
  venta: 'badge-orange',
  anulacion: 'badge-gray',
};

const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);

function fmtDate(ts: number) {
  return new Date(ts).toLocaleString('es-AR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function CamionetaPanel({ token, mine = false }: Props) {
  const [vans, setVans] = useState<VanSummary[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [items, setItems] = useState<VanItem[]>([]);
  const [movements, setMovements] = useState<VanMovement[]>([]);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');

  // carga
  const [showLoad, setShowLoad] = useState(false);
  const [query, setQuery] = useState('');
  const [product, setProduct] = useState<CatalogProduct | null>(null);
  const [loadQty, setLoadQty] = useState('1');
  const [loadNotes, setLoadNotes] = useState('');

  // devolución / muestra sobre un ítem de la camioneta
  const [acting, setActing] = useState<{ code: string; kind: 'devolucion' | 'muestra' } | null>(null);
  const [actQty, setActQty] = useState('');
  const [actNotes, setActNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const refreshVans = useCallback(() => {
    if (mine) return;
    fetchVans(token)
      .then((v) => {
        setVans(v);
        setSelected((cur) => cur || v.find((x) => x.units > 0)?.id || v[0]?.id || '');
      })
      .catch(() => {});
  }, [token, mine]);

  const refresh = useCallback(() => {
    if (!mine && !selected) return;
    fetchVan(token, mine ? undefined : selected)
      .then((d) => {
        setItems(d.items);
        setMovements(d.movements);
        setError('');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'No se pudo cargar la camioneta.'))
      .finally(() => setLoading(false));
  }, [token, mine, selected]);

  useEffect(refreshVans, [refreshVans]);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (!mine) fetchCatalog(token).then(setCatalog).catch(() => {});
  }, [token, mine]);

  const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);
  const totalValue = items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0);
  const owner = vans.find((v) => v.id === selected);
  const shownItems = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? items.filter((i) => i.description.toLowerCase().includes(q) || i.code.toLowerCase().includes(q)) : items;
  }, [items, filter]);

  const searchIndex = useMemo(() => buildSearchIndex(catalog), [catalog]);
  const suggestions = useMemo(() => {
    if (query.trim().length < 2) return [];
    return searchProducts(catalog, searchIndex, query, { limit: 8 });
  }, [catalog, searchIndex, query]);

  function openLoad() {
    setShowLoad(true);
    setQuery('');
    setProduct(null);
    setLoadQty('1');
    setLoadNotes('');
    setError('');
  }

  async function submitLoad() {
    if (saving || !selected) return;
    const quantity = parseInt(loadQty, 10);
    if (!product) { setError('Elegí un producto.'); return; }
    if (!Number.isFinite(quantity) || quantity <= 0) { setError('Ingresá una cantidad válida.'); return; }
    setSaving(true);
    setError('');
    try {
      await moveVanStock(token, { code: product.code, quantity, kind: 'carga', courierId: selected, notes: loadNotes.trim() || undefined });
      setProduct(null);
      setQuery('');
      setLoadQty('1');
      setLoadNotes('');
      refresh();
      refreshVans();
      fetchCatalog(token).then(setCatalog).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar a la camioneta.');
    } finally {
      setSaving(false);
    }
  }

  function startAct(code: string, kind: 'devolucion' | 'muestra') {
    setActing({ code, kind });
    setActQty('');
    setActNotes('');
    setError('');
  }

  async function submitAct() {
    if (!acting || saving || !selected) return;
    const quantity = parseInt(actQty, 10);
    if (!Number.isFinite(quantity) || quantity <= 0) { setError('Ingresá una cantidad válida.'); return; }
    setSaving(true);
    setError('');
    try {
      await moveVanStock(token, { code: acting.code, quantity, kind: acting.kind, courierId: selected, notes: actNotes.trim() || undefined });
      setActing(null);
      refresh();
      refreshVans();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo registrar el movimiento.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {!mine && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8, marginBottom: 16 }}>
          {vans.map((v) => (
            <button
              key={v.id}
              type="button"
              className="card"
              onClick={() => { setSelected(v.id); setShowLoad(false); setActing(null); setFilter(''); }}
              style={{ textAlign: 'left', cursor: 'pointer', padding: 12, borderColor: v.id === selected ? '#FE4806' : undefined, background: v.id === selected ? '#2d1100' : undefined }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fff', fontWeight: 600, fontSize: 14 }}>
                <Truck size={14} color="#FE4806" /> {v.name}
              </div>
              <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                {v.units > 0 ? `${v.units} u. · ${v.products} productos · ${fmt(v.value)}` : 'Vacía'}
              </div>
            </button>
          ))}
          {vans.length === 0 && <p style={{ color: '#666', fontSize: 14 }}>No hay vendedores ni repartidores activos.</p>}
        </div>
      )}

      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16, flexWrap: 'wrap' }}>
        <Truck size={22} color="#FE4806" />
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ fontSize: 22, fontWeight: 700, color: '#fff' }}>{totalUnits} unidades</div>
          <div style={{ fontSize: 12, color: '#888' }}>
            {mine ? 'En tu camioneta' : owner ? `Camioneta de ${owner.name}` : 'Elegí una camioneta'} · {items.length} producto{items.length !== 1 ? 's' : ''} · {fmt(totalValue)} a precio de venta
          </div>
        </div>
        {!mine && selected && (
          <button className={showLoad ? 'btn-secondary' : 'btn-primary'} onClick={() => (showLoad ? setShowLoad(false) : openLoad())}>
            {showLoad ? <><X size={14} /> Cerrar</> : <><Plus size={14} /> Cargar mercadería</>}
          </button>
        )}
      </div>
      {mine && (
        <p style={{ color: '#888', fontSize: 13, margin: '0 0 12px' }}>
          Lo que vendés y tenés en la camioneta se descuenta de acá. Para cargar o devolver mercadería, pedíselo al administrador.
        </p>
      )}

      {showLoad && !mine && (
        <div className="card" style={{ marginBottom: 16, maxWidth: 560 }}>
          <div style={{ color: '#888', fontSize: 12, marginBottom: 12 }}>
            La mercadería que cargás sale del stock del depósito y pasa a la camioneta de {owner?.name}.
          </div>

          <label>Producto</label>
          {product ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#0d2d1a', border: '1px solid #4ade8033', borderRadius: 10, padding: '10px 12px' }}>
              <div>
                <div style={{ color: '#4ade80', fontWeight: 600, fontSize: 14 }}>{product.description}</div>
                <div style={{ color: '#888', fontSize: 12 }}>{product.code} · en depósito: {product.stock}</div>
              </div>
              <button className="btn-secondary" style={{ padding: '4px 10px' }} onClick={() => setProduct(null)}>Cambiar</button>
            </div>
          ) : (
            <div style={{ position: 'relative' }}>
              <Search size={14} color="#666" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
              <input className="input-field" style={{ paddingLeft: 32 }} placeholder="Buscar por código o descripción..." value={query} onChange={(e) => setQuery(e.target.value)} />
              {suggestions.length > 0 && (
                <div className="card" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, padding: 6, marginTop: 4 }}>
                  {suggestions.map((p) => (
                    <div key={p.code} onClick={() => { setProduct(p); setQuery(''); }} style={{ padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}>
                      <div style={{ color: '#fff', fontSize: 13 }}>{p.description}</div>
                      <div style={{ color: '#666', fontSize: 12 }}>{p.code} · depósito: {p.stock}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10, marginTop: 14 }}>
            <div>
              <label>Cantidad</label>
              <input className="input-field" inputMode="numeric" value={loadQty} onChange={(e) => setLoadQty(e.target.value)} />
            </div>
            <div>
              <label>Observaciones (opcional)</label>
              <input className="input-field" value={loadNotes} onChange={(e) => setLoadNotes(e.target.value)} placeholder="Ej: muestras para taller nuevo" />
            </div>
          </div>

          <button className="btn-primary" style={{ width: '100%', justifyContent: 'center', padding: 12, marginTop: 16 }} onClick={() => void submitLoad()} disabled={saving}>
            <ArrowDownToLine size={14} /> Cargar a la camioneta
          </button>
        </div>
      )}

      {error && <div style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{error}</div>}

      {items.length > 8 && (
        <div style={{ position: 'relative', marginBottom: 10, maxWidth: 420 }}>
          <Search size={14} color="#666" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
          <input className="input-field" style={{ paddingLeft: 32 }} placeholder="Buscar en la camioneta..." value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      )}

      {loading && (mine || selected) ? (
        <p style={{ color: '#666', fontSize: 14 }}>Cargando camioneta...</p>
      ) : items.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>{mine ? 'Tu camioneta está vacía.' : 'La camioneta está vacía.'}</p>
      ) : (
        <div className="card table-wrap" style={{ padding: 0, marginBottom: 24 }}>
          <table>
            <thead>
              <tr>
                <th>Código</th>
                <th>Descripción</th>
                <th style={{ textAlign: 'right' }}>Cantidad</th>
                {!mine && <th style={{ textAlign: 'right' }}>Acción</th>}
              </tr>
            </thead>
            <tbody>
              {shownItems.map((i) => {
                const isActing = acting?.code === i.code;
                return (
                  <tr key={i.code}>
                    <td style={{ fontFamily: 'monospace', color: '#888' }}>{i.code}</td>
                    <td style={{ color: '#fff' }}>{i.description}</td>
                    <td style={{ textAlign: 'right' }}><strong style={{ color: i.quantity < 0 ? '#f87171' : '#4ade80' }}>{i.quantity}</strong></td>
                    {!mine && (
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {isActing ? (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ color: '#888', fontSize: 12 }}>{acting.kind === 'devolucion' ? 'Devolver' : 'Muestra'}</span>
                            <input
                              className="input-field"
                              style={{ width: 70, padding: '4px 8px' }}
                              inputMode="numeric"
                              autoFocus
                              placeholder="cant."
                              value={actQty}
                              onChange={(e) => setActQty(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void submitAct();
                                if (e.key === 'Escape') setActing(null);
                              }}
                            />
                            <input
                              className="input-field"
                              style={{ width: 150, padding: '4px 8px' }}
                              placeholder="obs. (opcional)"
                              value={actNotes}
                              onChange={(e) => setActNotes(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void submitAct();
                                if (e.key === 'Escape') setActing(null);
                              }}
                            />
                            <button className="btn-primary" style={{ padding: '4px 8px' }} onClick={() => void submitAct()} disabled={saving}><Check size={13} /></button>
                            <button className="btn-secondary" style={{ padding: '4px 8px' }} onClick={() => setActing(null)} disabled={saving}><X size={13} /></button>
                          </span>
                        ) : (
                          <span style={{ display: 'inline-flex', gap: 6 }}>
                            <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => startAct(i.code, 'muestra')}>
                              <PackageMinus size={13} /> Muestra
                            </button>
                            <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => startAct(i.code, 'devolucion')}>
                              <Undo2 size={13} /> Devolver
                            </button>
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {movements.length > 0 && (
        <>
          <h2 style={{ fontSize: 16, fontWeight: 700, color: '#fff', marginBottom: 10 }}>Movimientos</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {movements.map((m) => (
              <div key={m.id} className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 10 }}>
                <span className={`badge ${KIND_BADGE[m.kind] ?? 'badge-gray'}`}>{KIND_LABEL[m.kind] ?? m.kind}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ color: '#fff', fontSize: 13 }}>{m.quantity} × {m.description}</div>
                  <div style={{ color: '#666', fontSize: 11 }}>{m.staffName} · {fmtDate(m.createdAt)}</div>
                  {m.notes && <div style={{ color: '#888', fontSize: 12, marginTop: 2 }}>{m.notes}</div>}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
