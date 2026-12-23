import { arToday } from '../shared/dateFormat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, ShoppingCart, Trash2, Printer, Download, ChevronDown, ChevronUp, Tag } from 'lucide-react';
import { createSale, deleteSale, fetchCatalog, fetchPromos, fetchStaffList, fetchVan, subscribeClients, subscribeSales } from '../api';
import { downloadSaleDocPdf, printSaleDoc } from '../printSaleDoc';
import ProductItemPicker from '../shared/ProductItemPicker';
import InstallmentsList from '../shared/InstallmentsList';
import { saleDetail } from '../shared/saleDetail';
import MissingAddressBanner from '../shared/MissingAddressBanner';
import type { CatalogProduct, FieldClient, PaymentMethod, Promo, Sale, Staff, StreetOrderItem } from '../types';
import { parsePesos, pesosField, pesosInput } from '../pesos';

const PAY_METHODS: { id: PaymentMethod; label: string }[] = [
  { id: 'efectivo', label: 'Efectivo' },
  { id: 'transferencia', label: 'Transferencia' },
  { id: 'cheque', label: 'Cheque' },
  { id: 'echeq', label: 'Echeq' },
];
const FREQ_LABEL = { semanal: 'Semanal', quincenal: 'Quincenal', mensual: 'Mensual' } as const;
const FREQ_UNIT = { semanal: 'semana', quincenal: 'quincena', mensual: 'mes' } as const;

interface Props {
  token: string;
  /** Cuando se pasa (panel de repartidor), la venta se carga siempre a nombre de este usuario y no se puede elegir otro repartidor. */
  courier?: { id: string; name: string };
  canDelete?: boolean;
}

const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);

function fmtDate(ts: number) {
  return new Date(ts).toLocaleString('es-AR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function today(): string {
  return arToday();
}

export default function VentasPanel({ token, courier, canDelete = true }: Props) {
  const [sales, setSales] = useState<Sale[]>([]);
  const [clients, setClients] = useState<FieldClient[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [clientQuery, setClientQuery] = useState('');
  const [selectedClient, setSelectedClient] = useState<FieldClient | null>(null);
  const [courierId, setCourierId] = useState('');
  const [items, setItems] = useState<StreetOrderItem[]>([]);
  const [description, setDescription] = useState('');
  const [useInstallments, setUseInstallments] = useState(false);
  const [installmentsCount, setInstallmentsCount] = useState('12');
  const [firstDueDate, setFirstDueDate] = useState(today());
  const [frequency, setFrequency] = useState<'semanal' | 'quincenal' | 'mensual'>('semanal');
  // El cliente ya se lo llevó (no pasa por Transporte).
  const [delivered, setDelivered] = useState(false);
  // Cobro en el momento (solo sin cuotas).
  const [payNow, setPayNow] = useState(false);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('efectivo');
  const [payAmount, setPayAmount] = useState('');
  const [payCheck, setPayCheck] = useState('');
  const [payBank, setPayBank] = useState('');
  const [payDue, setPayDue] = useState('');
  const [error, setError] = useState('');
  const [courierFilter, setCourierFilter] = useState('todos');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [promos, setPromos] = useState<Promo[]>([]);
  const [promoId, setPromoId] = useState('');
  const [promoQty, setPromoQty] = useState('1');

  useEffect(() => subscribeSales(token, setSales), [token]);
  useEffect(() => subscribeClients(token, setClients), [token]);
  useEffect(() => { if (!courier) fetchStaffList(token).then(setStaff).catch(() => {}); }, [token, courier]);
  useEffect(() => { fetchCatalog(token).then(setCatalog).catch(() => {}); }, [token]);
  const loadPromos = useCallback(() => fetchPromos(token).then((r) => setPromos(r.promos.filter((p) => p.usable))).catch(() => {}), [token]);
  useEffect(() => { void loadPromos(); }, [loadPromos]);

  const couriers = useMemo(() => staff.filter((s) => s.role === 'repartidor' || s.role === 'vendedor'), [staff]);
  // Cuando el mostrador carga la venta a nombre de un repartidor, mostramos lo que lleva en su camioneta.
  const [courierVan, setCourierVan] = useState<{ id: string; stock: Map<string, number> } | null>(null);
  useEffect(() => {
    if (courier || !courierId) return;
    let cancelled = false;
    fetchVan(token, courierId)
      .then((r) => { if (!cancelled) setCourierVan({ id: courierId, stock: new Map(r.items.filter((i) => i.quantity > 0).map((i) => [i.code, i.quantity])) }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, courier, courierId]);
  const pickerVan =
    !courier && courierId && courierVan?.id === courierId
      ? { label: `la camioneta de ${couriers.find((c) => c.id === courierId)?.name ?? 'ese repartidor'}`, stock: courierVan.stock }
      : undefined;
  const courierNames = useMemo(() => Array.from(new Set(sales.map((s) => s.courierName))), [sales]);

  const suggestions = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return clients.filter((c) => c.name.toLowerCase().includes(q) || c.address.toLowerCase().includes(q) || (c.city ?? '').toLowerCase().includes(q)).slice(0, 6);
  }, [clients, clientQuery]);

  const filtered = useMemo(
    () => (courier ? sales : sales.filter((s) => courierFilter === 'todos' || s.courierName === courierFilter)),
    [sales, courierFilter, courier]
  );

  const total = useMemo(() => items.reduce((sum, it) => sum + it.subtotal, 0), [items]);
  const installmentsPreview = useMemo(() => {
    const count = parseInt(installmentsCount, 10);
    if (!useInstallments || !Number.isFinite(count) || count < 2 || total <= 0) return null;
    // Cuotas en pesos enteros: todas iguales y la última se lleva el resto (igual que el servidor).
    const pesos = Math.round(total);
    const base = Math.floor(pesos / count);
    const last = pesos - base * (count - 1);
    return { count, base, last };
  }, [useInstallments, installmentsCount, total]);

  function openAdd() {
    setSelectedClient(null);
    setClientQuery('');
    setCourierId('');
    setItems([]);
    setDescription('');
    setUseInstallments(false);
    setInstallmentsCount('12');
    setFirstDueDate(today());
    setFrequency('semanal');
    setDelivered(false);
    setPayNow(false);
    setPayMethod('efectivo');
    setPayAmount('');
    setPayCheck('');
    setPayBank('');
    setPayDue('');
    setError('');
    setPromoId('');
    setPromoQty('1');
    setShowForm(true);
    void loadPromos();
  }

  const selectedPromo = promos.find((p) => p.id === promoId);
  function addPromo() {
    if (!selectedPromo) { setError('Elegí una promo.'); return; }
    const qty = Math.max(1, parseInt(promoQty, 10) || 1);
    setError('');
    setItems((list) => [
      ...list,
      {
        promoId: selectedPromo.id,
        description: `Promo ${selectedPromo.name}`,
        quantity: qty,
        unitPrice: selectedPromo.price,
        subtotal: Math.round(selectedPromo.price * qty * 100) / 100,
        components: selectedPromo.items.map((i) => ({ code: i.code, description: i.description, quantity: i.quantity })),
      },
    ]);
    setPromoId('');
    setPromoQty('1');
  }

  // Evita que un doble toque cargue lo mismo dos veces.
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await doSubmit();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function doSubmit() {
    const assignedCourier = courier ?? couriers.find((c) => c.id === courierId);
    if (!selectedClient) { setError('Elegí un cliente.'); return; }
    if (!assignedCourier) { setError('Elegí un repartidor.'); return; }
    if (items.length === 0) { setError('Agregá al menos un producto.'); return; }
    const count = parseInt(installmentsCount, 10);
    if (useInstallments && (!Number.isFinite(count) || count < 2)) { setError('Ingresá una cantidad de cuotas válida (mínimo 2).'); return; }
    const isCheck = payMethod === 'cheque' || payMethod === 'echeq';
    const paid = payNow && !useInstallments ? (payAmount ? parsePesos(payAmount) : Math.round(total)) : 0;
    if (payNow && !useInstallments) {
      if (!Number.isFinite(paid) || paid <= 0 || paid > total + 0.5) { setError('Revisá el monto cobrado (no puede ser mayor que el total).'); return; }
      if (isCheck && (!payCheck.trim() || !payDue)) { setError(`Completá el número ${payMethod === 'echeq' ? 'del echeq' : 'de cheque'} y la fecha de cobro.`); return; }
    }
    try {
      await createSale(token, {
        clientId: selectedClient.id,
        clientName: selectedClient.name,
        courierId: assignedCourier.id,
        courierName: assignedCourier.name,
        description: description.trim() || undefined,
        items,
        installments: useInstallments ? { count, firstDueDate, frequency } : undefined,
        delivered,
        payment:
          payNow && !useInstallments
            ? {
                method: payMethod,
                amount: paid,
                checkNumber: isCheck ? payCheck.trim() : undefined,
                bank: isCheck ? payBank.trim() || undefined : undefined,
                checkDueDate: isCheck ? payDue : undefined,
              }
            : undefined,
      });
      setShowForm(false);
      fetchCatalog(token).then(setCatalog).catch(() => {});
      void loadPromos();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la venta.');
    }
  }

  async function remove(s: Sale) {
    if (!confirm(`¿Eliminar la venta de ${fmt(s.amount)} a ${s.clientName}?`)) return;
    await deleteSale(token, s.id);
    fetchCatalog(token).then(setCatalog).catch(() => {});
  }

  function installmentsLabel(s: Sale): string | undefined {
    return s.installments.length > 0 ? `${s.installments.length} x ${fmt(s.installments[0].amount)}` : undefined;
  }

  const clientOf = (s: Sale) => clients.find((c) => c.id === s.clientId);

  function printSale(s: Sale) {
    printSaleDoc({
      title: 'Venta',
      fileNameBase: `venta-${s.id}`,
      clientName: s.clientName,
      clientPhone: clientOf(s)?.phone,
      clientAddress: clientOf(s)?.address,
      clientCity: clientOf(s)?.city || clientOf(s)?.zoneName || undefined,
      staffName: s.courierName,
      items: s.items,
      total: s.amount,
      notes: s.description,
      installmentsLabel: installmentsLabel(s),
      createdAt: s.createdAt,
    });
  }

  function downloadSale(s: Sale) {
    void downloadSaleDocPdf({
      title: 'Venta',
      fileNameBase: `venta-${s.id}`,
      clientName: s.clientName,
      clientPhone: clientOf(s)?.phone,
      clientAddress: clientOf(s)?.address,
      clientCity: clientOf(s)?.city || clientOf(s)?.zoneName || undefined,
      staffName: s.courierName,
      items: s.items,
      total: s.amount,
      notes: s.description,
      installmentsLabel: installmentsLabel(s),
      createdAt: s.createdAt,
    });
  }

  const listTotal = filtered.reduce((sum, s) => sum + s.amount, 0);

  return (
    <div>
      <div className="card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <ShoppingCart size={22} color="#FE4806" />
          <div>
            <div style={{ fontSize: 22, fontWeight: 700, color: '#fff' }}>{fmt(listTotal)}</div>
            <div style={{ fontSize: 12, color: '#888' }}>{filtered.length} venta{filtered.length !== 1 ? 's' : ''} cargada{filtered.length !== 1 ? 's' : ''}</div>
          </div>
        </div>
        <button className="btn-primary" onClick={openAdd}><Plus size={14} /> Cargar venta</button>
      </div>

      {showForm && (
        <div className="card" style={{ marginBottom: 16 }}>
          <label>Cliente</label>
          {selectedClient && (
            <MissingAddressBanner
              key={selectedClient.id}
              token={token}
              client={selectedClient}
              canEdit
              onSaved={(address, city) => setSelectedClient({ ...selectedClient, address, city: city ?? selectedClient.city })}
            />
          )}
          {selectedClient ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#0d2d1a', border: '1px solid #4ade8033', borderRadius: 10, padding: '10px 12px', marginBottom: 10 }}>
              <div>
                <div style={{ color: '#4ade80', fontWeight: 600, fontSize: 14 }}>{selectedClient.name}</div>
                <div style={{ color: '#888', fontSize: 12 }}>{selectedClient.address}{selectedClient.city ? `, ${selectedClient.city}` : ''}</div>
              </div>
              <button className="btn-secondary" style={{ padding: '4px 10px' }} onClick={() => setSelectedClient(null)}>Cambiar</button>
            </div>
          ) : (
            <div style={{ position: 'relative', marginBottom: 10 }}>
              <input className="input-field" placeholder="Buscar por nombre o dirección..." value={clientQuery} onChange={(e) => setClientQuery(e.target.value)} />
              {suggestions.length > 0 && (
                <div className="card" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, padding: 6, marginTop: 4 }}>
                  {suggestions.map((c) => (
                    <div key={c.id} onClick={() => { setSelectedClient(c); setClientQuery(''); if (!courier && !courierId && c.sellerId) setCourierId(c.sellerId); }} style={{ padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}>
                      <div style={{ color: '#fff', fontSize: 13 }}>{c.name}</div>
                      <div style={{ color: '#666', fontSize: 12 }}>{c.address}{c.city ? `, ${c.city}` : ''}{!courier && c.sellerName ? ` · ${c.sellerName}` : ''}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!courier && (
            <>
              <label>Repartidor</label>
              <select className="input-field" value={courierId} onChange={(e) => setCourierId(e.target.value)} style={{ marginBottom: 14 }}>
                <option value="">Elegir...</option>
                {couriers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </>
          )}

          {promos.length > 0 && (
            <div className="card" style={{ marginBottom: 12, borderColor: '#FE480644' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Tag size={14} color="#FE4806" /> Agregar una promo
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 10 }}>
                <select className="input-field" value={promoId} onChange={(e) => setPromoId(e.target.value)}>
                  <option value="">Elegir promo…</option>
                  {promos.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} — {fmt(p.price)}</option>
                  ))}
                </select>
                <input className="input-field" inputMode="numeric" value={promoQty} onChange={(e) => setPromoQty(e.target.value)} aria-label="Cantidad de promos" />
              </div>
              {selectedPromo && (
                <div style={{ fontSize: 12, color: '#999', marginTop: 8 }}>
                  Incluye: {selectedPromo.items.map((i) => `${i.quantity} × ${i.description}`).join(' + ')}
                  {selectedPromo.available < (parseInt(promoQty, 10) || 1) && (
                    <span style={{ color: '#f87171' }}> · ⚠ No alcanza el stock (hay para {selectedPromo.available}); se puede cargar igual y queda en negativo.</span>
                  )}
                </div>
              )}
              <button className="btn-secondary" style={{ marginTop: 10, width: '100%', justifyContent: 'center' }} onClick={addPromo}>
                <Plus size={14} /> Agregar promo
              </button>
            </div>
          )}

          <ProductItemPicker catalog={catalog} items={items} onItemsChange={setItems} van={pickerVan} />

          <label style={{ marginTop: 14 }}>Nota (opcional)</label>
          <input className="input-field" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="ej: entrega en depósito" />

          <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" id="use-installments" checked={useInstallments} onChange={(e) => setUseInstallments(e.target.checked)} style={{ width: 16, height: 16 }} />
            <label htmlFor="use-installments" style={{ margin: 0, cursor: 'pointer' }}>Vender en cuotas</label>
          </div>
          {useInstallments && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10 }}>
              <div style={{ gridColumn: '1 / -1' }}>
                <label>Frecuencia de las cuotas</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  {(['semanal', 'quincenal', 'mensual'] as const).map((f) => (
                    <button key={f} type="button" className={frequency === f ? 'btn-primary' : 'btn-secondary'} style={{ flex: 1, justifyContent: 'center', padding: '8px 12px', fontSize: 13 }} onClick={() => setFrequency(f)}>
                      {FREQ_LABEL[f]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label>Cantidad de cuotas</label>
                <input className="input-field" inputMode="numeric" value={installmentsCount} onChange={(e) => setInstallmentsCount(e.target.value)} />
              </div>
              <div>
                <label>Fecha de la 1ª cuota</label>
                <input className="input-field" type="date" value={firstDueDate} onChange={(e) => setFirstDueDate(e.target.value)} />
              </div>
              {installmentsPreview && (
                <div style={{ gridColumn: '1 / -1', color: '#888', fontSize: 12 }}>
                  {installmentsPreview.base === installmentsPreview.last
                    ? `${installmentsPreview.count} cuotas de ${fmt(installmentsPreview.base)}`
                    : `${installmentsPreview.count - 1} cuotas de ${fmt(installmentsPreview.base)} y la última de ${fmt(installmentsPreview.last)}`}, una por {FREQ_UNIT[frequency]} desde el {firstDueDate.split('-').reverse().join('/')}.
                  {' '}Si algún monto quedó mal, después lo cambiás desde la cuenta corriente del cliente con "Editar cuotas".
                </div>
              )}
            </div>
          )}

          {!useInstallments && (
            <>
              <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="checkbox" id="pay-now" checked={payNow} onChange={(e) => setPayNow(e.target.checked)} style={{ width: 16, height: 16 }} />
                <label htmlFor="pay-now" style={{ margin: 0, cursor: 'pointer' }}>Se cobró en el momento (contado, cheque o echeq)</label>
              </div>
              {payNow && (
                <div className="card" style={{ marginTop: 10, padding: 12 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                    {PAY_METHODS.map((m) => (
                      <button key={m.id} type="button" className={payMethod === m.id ? 'btn-primary' : 'btn-secondary'} style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => setPayMethod(m.id)}>
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                    <div>
                      <label>Monto cobrado</label>
                      <input className="input-field" inputMode="numeric" placeholder={pesosField(total)} value={payAmount} onChange={(e) => setPayAmount(pesosInput(e.target.value))} />
                    </div>
                    {(payMethod === 'cheque' || payMethod === 'echeq') && (
                      <>
                        <div>
                          <label>Número {payMethod === 'echeq' ? 'del echeq' : 'de cheque'}</label>
                          <input className="input-field" value={payCheck} onChange={(e) => setPayCheck(e.target.value)} />
                        </div>
                        <div>
                          <label>Banco</label>
                          <input className="input-field" value={payBank} onChange={(e) => setPayBank(e.target.value)} />
                        </div>
                        <div>
                          <label>Fecha de cobro</label>
                          <input className="input-field" type="date" value={payDue} onChange={(e) => setPayDue(e.target.value)} />
                        </div>
                      </>
                    )}
                  </div>
                  <div style={{ color: '#888', fontSize: 12, marginTop: 8 }}>Si lo dejás vacío se toma el total. Queda registrado en Cobros.</div>
                </div>
              )}
            </>
          )}

          <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" id="delivered" checked={delivered} onChange={(e) => setDelivered(e.target.checked)} style={{ width: 16, height: 16 }} />
            <label htmlFor="delivered" style={{ margin: 0, cursor: 'pointer' }}>El cliente ya se lo llevó (no pasa por Transporte)</label>
          </div>
          <div style={{ color: '#777', fontSize: 12, marginTop: 4 }}>
            Si no, queda "a entregar" para Transporte. Lo que sale entero de tu camioneta se da por entregado solo.
          </div>

          {error && <div style={{ color: '#f87171', fontSize: 13, marginTop: 10 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
            <button className="btn-secondary" onClick={() => setShowForm(false)}>Cancelar</button>
            <button className="btn-primary" onClick={submit} disabled={submitting}>{submitting ? 'Cargando…' : 'Cargar venta'}</button>
          </div>
        </div>
      )}

      {!courier && (
        <div style={{ marginBottom: 12 }}>
          <select className="input-field" style={{ width: 220 }} value={courierFilter} onChange={(e) => setCourierFilter(e.target.value)}>
            <option value="todos">Todos los repartidores</option>
            {courierNames.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      )}

      {filtered.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>No hay ventas cargadas todavía.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {filtered.map((s) => (
            <div key={s.id} className="card" style={{ padding: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#888', padding: 2, flexShrink: 0 }}
                  onClick={() => setExpanded(expanded === s.id ? null : s.id)}
                >
                  {expanded === s.id ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ color: '#fff', fontWeight: 600, fontSize: 14 }}>{s.clientName}</div>
                  {saleDetail({ items: s.items }) && (
                    <div style={{ color: '#ddd', fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{saleDetail({ items: s.items }, { withoutCodes: true })}</div>
                  )}
                  <div style={{ color: '#888', fontSize: 12 }}>
                    {s.deliveryStatus === 'a_entregar' ? <span className="badge badge-yellow" style={{ marginRight: 6 }}>A entregar</span> : null}
                    {s.courierName} · {s.items.length} ítem{s.items.length !== 1 ? 's' : ''}
                    {s.installmentsTotal ? ` · en ${s.installmentsTotal} cuotas` : ''}
                    {s.description ? ` · ${s.description}` : ''} · {fmtDate(s.createdAt)}
                  </div>
                </div>
                <div style={{ color: '#FE4806', fontWeight: 700, fontSize: 15, flexShrink: 0 }}>{fmt(s.amount)}</div>
                <button className="btn-secondary" style={{ padding: '4px 8px', flexShrink: 0 }} onClick={() => printSale(s)}><Printer size={13} /></button>
                <button className="btn-secondary" style={{ padding: '4px 8px', flexShrink: 0 }} onClick={() => downloadSale(s)}><Download size={13} /></button>
                {canDelete && (
                  <button className="btn-danger" style={{ padding: '4px 8px', flexShrink: 0 }} onClick={() => remove(s)}><Trash2 size={13} /></button>
                )}
              </div>
              {expanded === s.id && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #2d2d2d', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {s.items.map((it, i) => (
                      <div key={i}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#ccc' }}>
                          <span>{it.quantity} × {it.description}</span>
                          <span style={{ color: '#999' }}>{fmt(it.subtotal)}</span>
                        </div>
                        {it.components && it.components.length > 0 && (
                          <div style={{ fontSize: 12, color: '#777', paddingLeft: 14 }}>
                            Incluye: {it.components.map((c) => `${c.quantity * it.quantity} × ${c.description}`).join(' + ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {s.installments.length > 0 && <InstallmentsList installments={s.installments} total={s.installmentsTotal ?? s.installments.length} detail={saleDetail(s, { withoutCodes: true }) || undefined} />}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
