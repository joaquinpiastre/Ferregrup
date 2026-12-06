import { useEffect, useMemo, useState } from 'react';
import { Pause, Pencil, Play, Plus, Tag, Trash2, X } from 'lucide-react';
import { createPromo, deletePromo, fetchCatalog, fetchStaffList, savePromoSettings, subscribePromos, updatePromo } from '../api';
import { buildSearchIndex, searchProducts } from './catalogSearch';
import type { CatalogProduct, Promo, PromoInput, Staff } from '../types';

// Promos: combos de productos con precio especial. El admin las arma para todos o para un vendedor;
// vendedores y repartidores arman las suyas (con el descuento máximo que fija el admin).
// Se venden desde "Ventas" y descuentan el stock de cada producto.

interface Props {
  token: string;
  isAdmin: boolean;
}

const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const fmt = (n: number) => money.format(n);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Error de conexión.');
const fmtDay = (d: string) => d.split('-').reverse().join('/');
/** Precio escrito a mano: acepta 25000, 25.000, 25000,50 o 25000.50. */
function parseMoney(raw: string): number {
  const s = raw.trim().replace(/\s|\$/g, '');
  if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.'));
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
  return Number(s);
}

type Filter = 'activas' | 'pausadas' | 'todas';

export default function PromosPanel({ token, isAdmin }: Props) {
  const [data, setData] = useState<{ promos: Promo[]; sellerMaxDiscount: number } | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('activas');
  const [editing, setEditing] = useState<Promo | 'new' | null>(null);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [maxInput, setMaxInput] = useState<string | null>(null);

  useEffect(
    () =>
      subscribePromos(
        token,
        (v) => {
          setData(v);
          setError('');
        },
        (e) => setError(errMsg(e))
      ),
    [token]
  );
  useEffect(() => {
    fetchCatalog(token).then(setCatalog).catch(() => {});
    if (isAdmin) fetchStaffList(token).then(setStaff).catch(() => {});
  }, [token, isAdmin]);

  const promos = useMemo(() => data?.promos ?? [], [data]);
  const shown = useMemo(
    () => promos.filter((p) => (filter === 'todas' ? true : filter === 'activas' ? p.usable : !p.usable)),
    [promos, filter]
  );
  const count = (f: Filter) => promos.filter((p) => (f === 'todas' ? true : f === 'activas' ? p.usable : !p.usable)).length;
  const maxDiscount = data?.sellerMaxDiscount ?? 10;

  function replace(p: Promo) {
    setData((d) => d && { ...d, promos: d.promos.some((x) => x.id === p.id) ? d.promos.map((x) => (x.id === p.id ? p : x)) : [p, ...d.promos] });
  }

  async function toggle(p: Promo) {
    try {
      replace(await updatePromo(token, p.id, { active: !p.active }));
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function remove(p: Promo) {
    if (!confirm(`¿Eliminar la promo "${p.name}"? Las ventas que ya se hicieron no cambian.`)) return;
    try {
      await deletePromo(token, p.id);
      setData((d) => d && { ...d, promos: d.promos.filter((x) => x.id !== p.id) });
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function saveMax() {
    const n = Number((maxInput ?? '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 90) {
      setError('El descuento máximo va de 0 a 90%.');
      return;
    }
    try {
      await savePromoSettings(token, n);
      setData((d) => d && { ...d, sellerMaxDiscount: n });
      setMaxInput(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  return (
    <div>
      <div className="card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Tag size={22} color="#FE4806" />
          <div>
            <div style={{ fontSize: 22, fontWeight: 700, color: '#fff' }}>{count('activas')} {count('activas') === 1 ? 'promo activa' : 'promos activas'}</div>
            <div style={{ fontSize: 12, color: '#888' }}>
              Se venden desde <b style={{ color: '#bbb' }}>Ventas</b> y descuentan el stock de cada producto.
            </div>
          </div>
        </div>
        <button className="btn-primary" onClick={() => setEditing('new')}>
          <Plus size={14} /> Armar promo
        </button>
      </div>

      {isAdmin ? (
        <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, flexWrap: 'wrap', padding: 14 }}>
          <span style={{ fontSize: 13, color: '#bbb', flex: '1 1 260px' }}>
            Descuento máximo que pueden poner los vendedores y repartidores en las promos que arman ellos:
          </span>
          {maxInput === null ? (
            <>
              <b style={{ color: '#fff', fontSize: 15 }}>{maxDiscount}%</b>
              <button className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setMaxInput(String(maxDiscount))}>
                Cambiar
              </button>
            </>
          ) : (
            <>
              <input className="input-field" style={{ width: 80 }} inputMode="decimal" value={maxInput} onChange={(e) => setMaxInput(e.target.value)} />
              <span style={{ color: '#888' }}>%</span>
              <button className="btn-primary" style={{ padding: '5px 12px', fontSize: 12 }} onClick={saveMax}>
                Guardar
              </button>
              <button className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setMaxInput(null)}>
                Cancelar
              </button>
            </>
          )}
        </div>
      ) : (
        <p style={{ color: '#888', fontSize: 13, margin: '0 0 14px' }}>
          Ves las promos del negocio y las tuyas. En las que armás vos, el descuento puede ser de hasta {maxDiscount}% sobre el precio de los productos sueltos.
        </p>
      )}

      {editing && (
        <PromoForm
          token={token}
          isAdmin={isAdmin}
          promo={editing === 'new' ? null : editing}
          catalog={catalog}
          staff={staff}
          maxDiscount={maxDiscount}
          onClose={() => setEditing(null)}
          onSaved={(p) => {
            replace(p);
            setEditing(null);
          }}
        />
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {(
          [
            ['activas', 'Activas'],
            ['pausadas', 'Pausadas o vencidas'],
            ['todas', 'Todas'],
          ] as [Filter, string][]
        ).map(([id, label]) => (
          <button key={id} className={filter === id ? 'btn-primary' : 'btn-secondary'} style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => setFilter(id)}>
            {label} <span style={{ opacity: 0.7 }}>({count(id)})</span>
          </button>
        ))}
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{error}</div>}

      {!data ? (
        <div style={{ color: '#777', fontSize: 14 }}>Cargando promos…</div>
      ) : shown.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', color: '#888', fontSize: 14, padding: 32 }}>
          {promos.length === 0 ? 'Todavía no hay promos. Tocá "Armar promo" para crear la primera.' : 'No hay promos en esta lista.'}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
          {shown.map((p) => (
            <PromoCard key={p.id} promo={p} isAdmin={isAdmin} onEdit={() => setEditing(p)} onToggle={() => toggle(p)} onDelete={() => remove(p)} />
          ))}
        </div>
      )}
    </div>
  );
}

function PromoCard({ promo: p, isAdmin, onEdit, onToggle, onDelete }: { promo: Promo; isAdmin: boolean; onEdit: () => void; onToggle: () => void; onDelete: () => void }) {
  const mine = p.ownerId !== null && p.createdBy === p.ownerId;
  const audience = !p.ownerId ? 'Para todos' : isAdmin ? (mine ? `Armada por ${p.ownerName}` : `Solo ${p.ownerName}`) : mine ? 'Tuya' : 'Para vos';
  const pricier = p.price > p.normalPrice;
  return (
    <div className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10, opacity: p.usable ? 1 : 0.7, borderColor: p.usable ? '#FE480644' : undefined }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: '#fff', fontWeight: 700, fontSize: 16 }}>{p.name}</div>
          {p.description && <div style={{ color: '#999', fontSize: 12, marginTop: 2 }}>{p.description}</div>}
        </div>
        {p.discountPct > 0 && <span className="badge badge-green">-{Math.round(p.discountPct)}%</span>}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <span className={`badge ${p.ownerId ? 'badge-orange' : 'badge-blue'}`}>{audience}</span>
        {!p.active && <span className="badge badge-gray">Pausada</span>}
        {p.expired && <span className="badge badge-red">Vencida</span>}
        {p.validUntil && !p.expired && <span className="badge badge-gray">Hasta el {fmtDay(p.validUntil)}</span>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, background: '#111', borderRadius: 8, padding: '8px 10px' }}>
        {p.items.map((i) => (
          <div key={i.code} style={{ display: 'flex', gap: 8, fontSize: 13, color: i.active ? '#ccc' : '#f87171' }}>
            <span style={{ color: '#FE4806', fontWeight: 700, minWidth: 24 }}>{i.quantity}×</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              {i.description}
              {!i.active && ' (ya no está en el catálogo)'}
            </span>
            <span style={{ color: i.stock < i.quantity ? '#f87171' : '#666', fontSize: 12, flexShrink: 0 }}>stock {i.stock}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        {p.normalPrice > p.price && <span style={{ color: '#777', textDecoration: 'line-through', fontSize: 13 }}>{fmt(p.normalPrice)}</span>}
        <span style={{ color: '#FE4806', fontWeight: 800, fontSize: 22 }}>{fmt(p.price)}</span>
        {p.normalPrice > p.price && <span style={{ color: '#4ade80', fontSize: 12 }}>ahorra {fmt(p.normalPrice - p.price)}</span>}
      </div>
      {pricier && <div style={{ color: '#fbbf24', fontSize: 12 }}>⚠ Con los precios de hoy, la promo sale más cara que los productos sueltos ({fmt(p.normalPrice)}). Conviene revisarla.</div>}
      {isAdmin && p.cost !== undefined && p.profit !== undefined && (
        <div style={{ fontSize: 12, color: p.profit < 0 ? '#f87171' : '#9ca3af' }}>
          Costo con IVA {fmt(p.cost)} · Ganancia {fmt(p.profit)}
          {p.cost > 0 ? ` (${Math.round((p.profit / p.cost) * 100)}%)` : ''}
        </div>
      )}
      <div style={{ fontSize: 12, color: '#888' }}>
        {p.available > 0 ? `Alcanza el stock para ${p.available}` : 'Sin stock suficiente (se puede vender igual y queda en negativo)'} · Vendida {p.sold} {p.sold === 1 ? 'vez' : 'veces'}
      </div>
      {p.canEdit && (
        <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
          <button className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onEdit}>
            <Pencil size={12} /> Editar
          </button>
          <button className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={onToggle}>
            {p.active ? <Pause size={12} /> : <Play size={12} />} {p.active ? 'Pausar' : 'Activar'}
          </button>
          <button className="btn-danger" style={{ padding: '5px 10px', fontSize: 12, marginLeft: 'auto' }} onClick={onDelete}>
            <Trash2 size={12} />
          </button>
        </div>
      )}
    </div>
  );
}

interface FormProps {
  token: string;
  isAdmin: boolean;
  promo: Promo | null;
  catalog: CatalogProduct[];
  staff: Staff[];
  maxDiscount: number;
  onClose: () => void;
  onSaved: (p: Promo) => void;
}

function PromoForm({ token, isAdmin, promo, catalog, staff, maxDiscount, onClose, onSaved }: FormProps) {
  const [name, setName] = useState(promo?.name ?? '');
  const [description, setDescription] = useState(promo?.description ?? '');
  const [items, setItems] = useState<{ code: string; quantity: number }[]>(promo?.items.map((i) => ({ code: i.code, quantity: i.quantity })) ?? []);
  const [price, setPrice] = useState(promo ? String(promo.price) : '');
  const [validUntil, setValidUntil] = useState(promo?.validUntil ?? '');
  const [ownerId, setOwnerId] = useState(promo?.ownerId ?? '');
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const byCode = useMemo(() => new Map(catalog.map((p) => [p.code, p])), [catalog]);
  const index = useMemo(() => buildSearchIndex(catalog), [catalog]);
  const suggestions = useMemo(() => (query.trim().length >= 2 ? searchProducts(catalog, index, query, { limit: 8 }) : []), [catalog, index, query]);
  const sellers = useMemo(() => staff.filter((s) => s.role === 'vendedor' || s.role === 'repartidor'), [staff]);

  const normal = items.reduce((s, i) => s + (byCode.get(i.code)?.unitPrice ?? 0) * i.quantity, 0);
  const cost = items.reduce((s, i) => {
    const p = byCode.get(i.code);
    return p?.costPrice === undefined ? NaN : s + p.costPrice * (1 + p.ivaRate / 100) * i.quantity;
  }, 0);
  const priceNum = parseMoney(price);
  const discount = normal > 0 && priceNum > 0 ? ((normal - priceNum) / normal) * 100 : 0;
  const minPrice = Math.ceil(normal * (1 - maxDiscount / 100));

  function add(p: CatalogProduct) {
    setItems((list) => (list.some((i) => i.code === p.code) ? list.map((i) => (i.code === p.code ? { ...i, quantity: i.quantity + 1 } : i)) : [...list, { code: p.code, quantity: 1 }]));
    setQuery('');
  }
  const setQty = (code: string, q: number) => setItems((list) => list.map((i) => (i.code === code ? { ...i, quantity: Math.max(1, Math.min(999, q)) } : i)));

  async function save() {
    setError('');
    if (name.trim().length < 2) return setError('Ponele un nombre a la promo.');
    if (items.length === 0) return setError('Agregá al menos un producto.');
    if (!Number.isFinite(priceNum) || priceNum <= 0) return setError('Poné el precio de la promo.');
    if (priceNum > normal + 0.5) return setError(`El precio no puede ser mayor que los productos sueltos (${fmt(normal)}).`);
    if (!isAdmin && discount > maxDiscount + 0.01) return setError(`Tu descuento máximo es ${maxDiscount}%: el precio mínimo es ${fmt(minPrice)}.`);
    const body: PromoInput = {
      name: name.trim(),
      description: description.trim() || null,
      price: Math.round(priceNum * 100) / 100,
      items,
      validUntil: validUntil || null,
      ...(isAdmin ? { ownerId: ownerId || null } : {}),
    };
    setSaving(true);
    try {
      onSaved(promo ? await updatePromo(token, promo.id, body) : await createPromo(token, body));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ marginBottom: 16, borderColor: '#FE480666' }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ color: '#fff', fontWeight: 700, fontSize: 16, flex: 1 }}>{promo ? 'Editar promo' : 'Nueva promo'}</div>
        <button className="btn-secondary" style={{ padding: '4px 8px' }} onClick={onClose} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
        <div>
          <label>Nombre</label>
          <input className="input-field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej.: Kit taladro + mechas" maxLength={80} />
        </div>
        <div>
          <label>Detalle (opcional)</label>
          <input className="input-field" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ej.: Ideal para obra" maxLength={300} />
        </div>
      </div>

      <label style={{ marginTop: 12 }}>Productos de la promo</label>
      <div style={{ position: 'relative' }}>
        <input className="input-field" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar en el catálogo para agregar…" />
        {suggestions.length > 0 && (
          <div className="card" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, padding: 6, marginTop: 4, maxHeight: 280, overflowY: 'auto' }}>
            {suggestions.map((p) => (
              <div
                key={p.code}
                onClick={() => add(p)}
                style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}
                onMouseEnter={(e) => (e.currentTarget.style.background = '#2d2d2d')}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <span style={{ flex: 1, color: '#fff', fontSize: 13, minWidth: 0 }}>{p.description}</span>
                <span className={`badge ${p.stock > 0 ? 'badge-green' : 'badge-red'}`}>Stock {p.stock}</span>
                <span style={{ color: '#FE4806', fontWeight: 600, fontSize: 13 }}>{fmt(p.unitPrice)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {items.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          {items.map((i) => {
            const p = byCode.get(i.code);
            return (
              <div key={i.code} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#111', padding: '6px 10px', borderRadius: 8 }}>
                <input
                  className="input-field"
                  style={{ width: 64, padding: '4px 8px', textAlign: 'center' }}
                  inputMode="numeric"
                  value={i.quantity}
                  onChange={(e) => setQty(i.code, parseInt(e.target.value, 10) || 1)}
                  aria-label="Cantidad"
                />
                <span style={{ flex: 1, color: p ? '#fff' : '#f87171', fontSize: 13, minWidth: 0 }}>{p?.description ?? `${i.code} (no está en el catálogo)`}</span>
                <span style={{ color: '#999', fontSize: 13 }}>{p ? fmt(p.unitPrice * i.quantity) : '—'}</span>
                <button style={{ background: 'none', border: 'none', color: '#f87171', cursor: 'pointer' }} onClick={() => setItems((l) => l.filter((x) => x.code !== i.code))} aria-label="Quitar">
                  <Trash2 size={13} />
                </button>
              </div>
            );
          })}
          <div style={{ textAlign: 'right', color: '#999', fontSize: 13 }}>
            Sueltos: <b style={{ color: '#fff' }}>{fmt(normal)}</b>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, marginTop: 12 }}>
        <div>
          <label>Precio de la promo</label>
          <input className="input-field" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0" />
          {items.length > 0 && (
            <div style={{ fontSize: 12, marginTop: 6, color: !isAdmin && discount > maxDiscount + 0.01 ? '#f87171' : '#9ca3af' }}>
              {priceNum > 0 ? `Descuento: ${discount.toFixed(1).replace('.', ',')}%` : ''}
              {!isAdmin && ` · Mínimo permitido: ${fmt(minPrice)} (${maxDiscount}%)`}
            </div>
          )}
          {isAdmin && items.length > 0 && Number.isFinite(cost) && priceNum > 0 && (
            <div style={{ fontSize: 12, marginTop: 4, color: priceNum - cost < 0 ? '#f87171' : '#9ca3af' }}>
              Costo con IVA {fmt(cost)} · Ganancia {fmt(priceNum - cost)}
              {cost > 0 ? ` (${Math.round(((priceNum - cost) / cost) * 100)}%)` : ''}
            </div>
          )}
        </div>
        <div>
          <label>Vale hasta (opcional)</label>
          <input className="input-field" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </div>
        {isAdmin && (
          <div>
            <label>¿Para quién?</label>
            <select className="input-field" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">Todos los vendedores y repartidores</option>
              {sellers.map((s) => (
                <option key={s.id} value={s.id}>
                  Solo {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {error && <div style={{ color: '#f87171', fontSize: 13, marginTop: 10 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
        <button className="btn-secondary" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn-primary" onClick={save} disabled={saving}>
          {saving ? 'Guardando…' : promo ? 'Guardar cambios' : 'Crear promo'}
        </button>
      </div>
    </div>
  );
}
