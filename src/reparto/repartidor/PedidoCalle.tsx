import { useEffect, useMemo, useState } from 'react';
import { Plus, Send, Trash2, PackageCheck } from 'lucide-react';
import { sameStreet } from '../address';
import { createStreetOrder, fetchCatalog, subscribeClients, updateStreetOrderStatus } from '../api';
import type { CatalogProduct, FieldClient, Session, StreetOrder, StreetOrderItem } from '../types';
import { parsePesos, pesosField, pesosInput } from '../pesos';
import { buildSearchIndex, searchProducts } from '../shared/catalogSearch';

interface Props {
  session: Session;
  orders: StreetOrder[];
  onOrderCreated: (order: StreetOrder) => void;
  onOrderChanged: () => void;
}

const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);

const STATUS_LABEL: Record<StreetOrder['status'], string> = {
  pendiente: 'Pendiente',
  visto: 'Visto por el local',
  nota: 'Con nota del local',
  armado: 'Armado, listo para retirar',
  retirado: 'Retirado',
  cancelado: 'Cancelado',
};

export default function PedidoCalle({ session, orders, onOrderCreated, onOrderChanged }: Props) {
  const [clients, setClients] = useState<FieldClient[]>([]);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);

  useEffect(() => subscribeClients(session.token, setClients), [session.token]);
  useEffect(() => { fetchCatalog(session.token).then(setCatalog).catch(() => {}); }, [session.token]);

  const [streetLabel, setStreetLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<StreetOrderItem[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const [clientQuery, setClientQuery] = useState('');
  const [selectedClient, setSelectedClient] = useState<FieldClient | null>(null);
  const [clientPhone, setClientPhone] = useState('');

  const [productQuery, setProductQuery] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [selectedCode, setSelectedCode] = useState<string | undefined>();
  // Filtro de la búsqueda: todos los productos o solo los que hay (en el negocio o en la camioneta).
  const [onlyStock, setOnlyStock] = useState(false);

  const clientSuggestions = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return clients.filter((c) => c.name.toLowerCase().includes(q) || c.address.toLowerCase().includes(q)).slice(0, 6);
  }, [clientQuery, clients]);

  const searchIndex = useMemo(() => buildSearchIndex(catalog), [catalog]);
  const productSuggestions = useMemo(() => {
    if (productQuery.trim().length < 2 || selectedCode) return [];
    const has = (p: CatalogProduct) => p.stock > 0 || (p.vanQuantity ?? 0) > 0;
    const found = searchProducts(catalog, searchIndex, productQuery, { limit: 60, keep: onlyStock ? has : undefined });
    // Primero lo que hay para entregar; después lo que no tiene stock.
    return [...found.filter(has), ...found.filter((p) => !has(p))].slice(0, 10);
  }, [productQuery, catalog, searchIndex, onlyStock, selectedCode]);
  const selectedProduct = selectedCode ? catalog.find((p) => p.code === selectedCode) : undefined;

  const nearbyClients = useMemo(() => {
    if (!streetLabel.trim()) return [];
    return clients
      .filter((c) => c.id !== selectedClient?.id && sameStreet(c.address, streetLabel))
      .map((c) => ({ name: c.name, address: c.address }));
  }, [clients, streetLabel, selectedClient]);

  const total = useMemo(() => items.reduce((sum, it) => sum + it.subtotal, 0), [items]);

  const myOrders = useMemo(
    () =>
      orders
        .filter((o) => o.courierId === session.staff.id)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 10),
    [orders, session.staff.id]
  );

  function pickClient(c: FieldClient) {
    setSelectedClient(c);
    setClientQuery('');
    if (c.phone) setClientPhone(c.phone);
    if (!streetLabel.trim()) setStreetLabel(c.address);
  }

  function pickProduct(p: CatalogProduct) {
    setProductQuery(p.description);
    setUnitPrice(pesosField(p.unitPrice));
    setSelectedCode(p.code);
  }

  function addItem() {
    const description = productQuery.trim();
    const price = parsePesos(unitPrice);
    const qty = Math.max(1, parseInt(quantity, 10) || 1);
    if (!description) {
      setError('Escribí qué producto es.');
      return;
    }
    if (!Number.isFinite(price) || price <= 0) {
      setError('Ingresá un precio unitario válido.');
      return;
    }
    setError('');
    setItems((prev) => [
      ...prev,
      { code: selectedCode, description, quantity: qty, unitPrice: price, subtotal: Math.round(price * qty * 100) / 100 },
    ]);
    setProductQuery('');
    setUnitPrice('');
    setQuantity('1');
    setSelectedCode(undefined);
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  }

  async function submit() {
    setError('');
    if (!streetLabel.trim()) {
      setError('Indicá la calle de referencia.');
      return;
    }
    if (items.length === 0) {
      setError('Agregá al menos un producto.');
      return;
    }
    setSending(true);
    try {
      const order = await createStreetOrder(session.token, {
        streetKey: streetLabel.trim().toLowerCase(),
        streetLabel: streetLabel.trim(),
        courierId: session.staff.id,
        courierName: session.staff.name,
        items,
        total,
        notes: notes.trim() || undefined,
        nearbyClients,
        clientName: selectedClient?.name ?? (clientQuery.trim() || undefined),
        clientPhone: clientPhone.trim() || undefined,
        status: 'pendiente',
      });
      onOrderCreated(order);
      setItems([]);
      setNotes('');
      setSelectedClient(null);
      setClientQuery('');
      setClientPhone('');
      setStreetLabel('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo enviar el pedido.');
    } finally {
      setSending(false);
    }
  }

  async function markPickedUp(id: string) {
    await updateStreetOrderStatus(session.token, id, 'retirado');
    onOrderChanged();
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card">
        <label>Cliente (opcional)</label>
        {selectedClient ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#0d2d1a', border: '1px solid #4ade8033', borderRadius: 10, padding: '10px 12px' }}>
            <div>
              <div style={{ color: '#4ade80', fontWeight: 600, fontSize: 14 }}>{selectedClient.name}</div>
              <div style={{ color: '#888', fontSize: 12 }}>{selectedClient.address}</div>
            </div>
            <button className="btn-secondary" style={{ padding: '4px 10px' }} onClick={() => { setSelectedClient(null); setClientPhone(''); }}>Cambiar</button>
          </div>
        ) : (
          <div style={{ position: 'relative' }}>
            <input className="input-field" placeholder="Buscar en tus clientes o escribir el nombre..." value={clientQuery} onChange={(e) => setClientQuery(e.target.value)} />
            {clientSuggestions.length > 0 && (
              <div className="card" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, padding: 6, marginTop: 4 }}>
                {clientSuggestions.map((c) => (
                  <div key={c.id} onClick={() => pickClient(c)} style={{ padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = '#2d2d2d')}
                    onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                    <div style={{ color: '#fff', fontSize: 13 }}>{c.name}</div>
                    <div style={{ color: '#666', fontSize: 12 }}>{c.address}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <label style={{ marginTop: 14 }}>Teléfono del cliente (sale en el remito)</label>
        <input className="input-field" inputMode="tel" placeholder="Ej: 260 4123456" value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} />

        <label style={{ marginTop: 14 }}>Calle de referencia</label>
        <input className="input-field" placeholder="Ej: Av. San Martín 1200" value={streetLabel} onChange={(e) => setStreetLabel(e.target.value)} />
        {nearbyClients.length > 0 && (
          <div style={{ marginTop: 8, background: '#2d1100', border: '1px solid #FE480633', borderRadius: 10, padding: 10 }}>
            <div style={{ color: '#FE4806', fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Otros clientes de la ruta en esa calle</div>
            {nearbyClients.map((c) => (
              <div key={c.name + c.address} style={{ color: '#ccc', fontSize: 12 }}>· {c.name} — {c.address}</div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Agregar producto</div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
          <label style={{ margin: 0 }}>Producto</label>
          <div style={{ display: 'flex', gap: 4 }} role="group" aria-label="Filtro de stock">
            <button type="button" className={!onlyStock ? 'btn-primary' : 'btn-secondary'} style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setOnlyStock(false)}>Todos</button>
            <button type="button" className={onlyStock ? 'btn-primary' : 'btn-secondary'} style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setOnlyStock(true)}>Solo con stock</button>
          </div>
        </div>
        <div style={{ position: 'relative' }}>
          <input className="input-field" placeholder="Buscar en el catálogo o escribir manualmente..." value={productQuery}
            onChange={(e) => { setProductQuery(e.target.value); setSelectedCode(undefined); }} />
          {productSuggestions.length > 0 && (
            <div className="card" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, padding: 6, marginTop: 4 }}>
              {productSuggestions.map((p) => (
                <div key={p.code} onClick={() => pickProduct(p)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#2d2d2d')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
                  <span style={{ color: '#fff', fontSize: 13, flex: 1, minWidth: 0 }}>{p.description}</span>
                  {(p.vanQuantity ?? 0) > 0 && <span className="badge badge-orange" style={{ flexShrink: 0 }}>Camioneta: {p.vanQuantity}</span>}
                  {p.stock <= 0
                    ? <span className="badge badge-red" style={{ flexShrink: 0 }}>Sin stock</span>
                    : <span className="badge badge-green" style={{ flexShrink: 0 }}>Stock: {p.stock}</span>}
                  <span style={{ color: '#FE4806', fontWeight: 600, fontSize: 13, flexShrink: 0 }}>{fmt(p.unitPrice)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {productQuery.trim().length >= 2 && !selectedCode && productSuggestions.length === 0 && (
          <div style={{ color: '#facc15', fontSize: 12, marginTop: 6 }}>
            {onlyStock ? 'No hay productos con stock que coincidan (tocá "Todos" para ver también los que no tienen).' : 'No se encontró en el catálogo: se agrega como producto suelto.'}
          </div>
        )}
        {selectedProduct && (
          <div style={{ background: '#10241a', border: '1px solid #1f5135', borderRadius: 10, padding: '10px 12px', marginTop: 10, fontSize: 13 }}>
            <div style={{ color: '#fff', fontWeight: 700 }}>{selectedProduct.description}</div>
            <div style={{ color: '#9ca3af', marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: '2px 14px' }}>
              <span>Código {selectedProduct.code}</span>
              <span>Precio {fmt(selectedProduct.unitPrice)}</span>
              <span style={{ color: selectedProduct.stock > 0 ? '#4ade80' : '#f87171' }}>En el negocio: {selectedProduct.stock}</span>
              {(selectedProduct.vanQuantity ?? 0) > 0 && <span style={{ color: '#fb923c' }}>En tu camioneta: {selectedProduct.vanQuantity}</span>}
            </div>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
          <div>
            <label>Precio unitario</label>
            <input className="input-field" inputMode="numeric" placeholder="0" value={unitPrice} onChange={(e) => setUnitPrice(pesosInput(e.target.value))} />
          </div>
          <div>
            <label>Cantidad</label>
            <input className="input-field" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </div>
        </div>
        <button className="btn-secondary" style={{ marginTop: 10, width: '100%', justifyContent: 'center' }} onClick={addItem}>
          <Plus size={14} /> Agregar al pedido
        </button>
      </div>

      {items.length > 0 && (
        <div className="card">
          <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Ítems del pedido</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {items.map((it, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#111', padding: '8px 12px', borderRadius: 8 }}>
                <span style={{ flex: 1, fontSize: 13, color: '#fff' }}>{it.quantity} × {it.description}</span>
                <span style={{ color: '#FE4806', fontWeight: 600, fontSize: 13 }}>{fmt(it.subtotal)}</span>
                <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#f87171', padding: 2 }} onClick={() => removeItem(i)}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
          <div style={{ textAlign: 'right', marginTop: 10, fontSize: 16, fontWeight: 700, color: '#FE4806' }}>Total: {fmt(total)}</div>
        </div>
      )}

      <div className="card">
        <label>Notas para el local (opcional)</label>
        <textarea className="input-field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ej: dejar en depósito / factura a nombre de..." style={{ resize: 'vertical' }} />
      </div>

      {error && <div style={{ color: '#f87171', fontSize: 13 }}>{error}</div>}

      <button className="btn-primary" style={{ width: '100%', justifyContent: 'center', padding: '12px' }} onClick={submit} disabled={sending}>
        <Send size={16} /> {sending ? 'Enviando...' : 'Enviar pedido al local'}
      </button>

      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Mis pedidos al local</div>
        {myOrders.length === 0 ? (
          <p style={{ color: '#666', fontSize: 13 }}>Todavía no enviaste pedidos.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {myOrders.map((o) => (
              <div key={o.id} className="card">
                {o.clientName && <div className="badge badge-blue" style={{ marginBottom: 6 }}>{o.clientName}</div>}
                <div style={{ color: '#fff', fontWeight: 600, fontSize: 15 }}>{o.streetLabel} · {fmt(o.total)}</div>
                <div style={{ color: '#999', fontSize: 13, marginTop: 4 }}>Estado: {STATUS_LABEL[o.status]}</div>
                {o.status === 'armado' && (
                  <button className="btn-primary" style={{ marginTop: 10, width: '100%', justifyContent: 'center' }} onClick={() => markPickedUp(o.id)}>
                    <PackageCheck size={14} /> Marcar retirado
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
