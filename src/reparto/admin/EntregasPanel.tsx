import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, MapPin, MessageCircle, Phone, Printer, RotateCcw, Search, Truck } from 'lucide-react';
import { fetchDeliveries, setDeliveryStatus, subscribeDeliveries } from '../api';
import { printHtml } from '../docPrint';
import { printSaleDoc } from '../printSaleDoc';
import type { Delivery, DeliveryStatus } from '../types';

interface Props {
  token: string;
  /** Pestaña con la que arranca (el transporte tiene "Entregadas" como sección aparte). */
  initialTab?: DeliveryStatus;
  hideTabs?: boolean;
}

const DAY = 86_400_000;
const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtDateTime = (ms: number) => new Date(ms).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Días enteros desde la venta (0 = hoy). */
function daysLate(createdAt: number): number {
  const start = new Date(createdAt);
  start.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((today.getTime() - start.getTime()) / DAY));
}

function lateBadge(days: number) {
  if (days === 0) return { label: 'De hoy', color: '#4ade80', bg: 'rgba(74,222,128,0.12)' };
  if (days <= 2) return { label: `${days} día${days > 1 ? 's' : ''} de atraso`, color: '#facc15', bg: 'rgba(250,204,21,0.12)' };
  return { label: `${days} días de atraso`, color: '#f87171', bg: 'rgba(248,113,113,0.14)' };
}

const mapsUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
function waUrl(phone: string): string {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (!digits.startsWith('54')) digits = `549${digits}`;
  return `https://wa.me/${digits}`;
}

function guideHtml(groups: [string, Delivery[]][]): string {
  const now = new Date();
  const sections = groups
    .map(
      ([zone, list]) => `
      <h2>${esc(zone)} <span>(${list.length})</span></h2>
      <table>
        <thead><tr><th style="width:26px">✓</th><th>Cliente</th><th>Dirección / teléfono</th><th>Qué lleva</th><th style="width:80px">Total</th><th style="width:70px">Atraso</th></tr></thead>
        <tbody>
          ${list
            .map((d) => {
              const days = daysLate(d.createdAt);
              return `<tr>
                <td class="box"></td>
                <td><b>${esc(d.clientName)}</b><div class="small">Vendió ${esc(d.courierName)} · ${fmtDate(d.createdAt)}</div></td>
                <td>${esc(d.address ?? '—')}${d.phone ? `<div class="small">Tel: ${esc(d.phone)}</div>` : ''}${d.deliveryNotes ? `<div class="small">Nota: ${esc(d.deliveryNotes)}</div>` : ''}</td>
                <td class="small">${d.items.map((it) => `${it.quantity} x ${esc(it.description)}`).join('<br>')}</td>
                <td>${fmt(d.amount)}${d.installmentsTotal ? '<div class="small">en cuotas</div>' : ''}</td>
                <td class="${days >= 3 ? 'late' : ''}">${days === 0 ? 'hoy' : `${days} d`}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>`
    )
    .join('');
  const total = groups.reduce((n, [, l]) => n + l.length, 0);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Guía de entrega</title>
  <style>
    body { font-family: Arial, sans-serif; color: #111; margin: 24px; font-size: 12px; }
    h1 { font-size: 20px; margin: 0 0 4px; } .sub { color: #555; margin-bottom: 16px; }
    h2 { font-size: 15px; margin: 18px 0 6px; padding: 4px 8px; background: #FE4806; color: #fff; border-radius: 4px; }
    h2 span { font-weight: normal; }
    table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
    tr { page-break-inside: avoid; }
    th, td { border: 1px solid #bbb; padding: 5px 6px; vertical-align: top; text-align: left; }
    th { background: #f0f0f0; font-size: 11px; }
    .small { font-size: 11px; color: #444; } .box { width: 26px; } .late { color: #c00; font-weight: bold; }
  </style></head><body>
  <h1>Guía de entrega — El Maná</h1>
  <div class="sub">${now.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · ${total} entrega${total !== 1 ? 's' : ''}</div>
  ${sections}
  </body></html>`;
}

export default function EntregasPanel({ token, initialTab = 'a_entregar', hideTabs = false }: Props) {
  const [tab, setTab] = useState<DeliveryStatus>(initialTab);
  const [list, setList] = useState<Delivery[]>([]);
  // Pestaña cuyos datos ya llegaron (al cambiar de pestaña vuelve a "Cargando…").
  const [loadedTab, setLoadedTab] = useState<DeliveryStatus | null>(null);
  const loaded = loadedTab === tab;
  const [error, setError] = useState('');
  const [zone, setZone] = useState('todas');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    return subscribeDeliveries(
      token,
      tab,
      (d) => { setList(d); setLoadedTab(tab); setError(''); },
      (e) => setError(e instanceof Error ? e.message : 'Error de conexión.')
    );
  }, [token, tab]);

  const zones = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of list) m.set(d.zoneName ?? 'Sin zona', (m.get(d.zoneName ?? 'Sin zona') ?? 0) + 1);
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0], 'es'));
  }, [list]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list
      .filter((d) => zone === 'todas' || (d.zoneName ?? 'Sin zona') === zone)
      .filter((d) => !q || d.clientName.toLowerCase().includes(q) || (d.address ?? '').toLowerCase().includes(q) || d.courierName.toLowerCase().includes(q));
  }, [list, zone, search]);

  const groups = useMemo(() => {
    const m = new Map<string, Delivery[]>();
    for (const d of filtered) {
      const k = d.zoneName ?? 'Sin zona';
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return Array.from(m.entries()).sort((a, b) => (a[0] === 'Sin zona' ? 1 : b[0] === 'Sin zona' ? -1 : a[0].localeCompare(b[0], 'es')));
  }, [filtered]);

  const lateCount = useMemo(() => (tab === 'a_entregar' ? list.filter((d) => daysLate(d.createdAt) >= 3).length : 0), [list, tab]);

  async function mark(d: Delivery, status: DeliveryStatus) {
    let notes: string | undefined;
    if (status === 'entregada') {
      const n = prompt(`Entregar a ${d.clientName}.\nSi querés, dejá una nota (quién recibió, etc.). Aceptar para confirmar:`, '');
      if (n === null) return;
      notes = n.trim() || undefined;
    } else if (!confirm(`¿Volver a poner la venta de ${d.clientName} como "a entregar"?`)) return;
    setBusy(d.id);
    try {
      await setDeliveryStatus(token, d.id, status, notes);
      setList((prev) => prev.filter((x) => x.id !== d.id));
      void fetchDeliveries(token, tab).then(setList).catch(() => {});
    } catch (e) {
      alert(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(null);
    }
  }

  function printOne(d: Delivery) {
    printSaleDoc({
      title: 'Venta',
      fileNameBase: `remito-${d.id}`,
      clientName: d.clientName,
      clientPhone: d.phone ?? undefined,
      clientAddress: d.address ?? undefined,
      clientCity: d.city || d.zoneName || undefined,
      staffName: d.courierName,
      items: d.items,
      total: d.amount,
      notes: d.description,
      createdAt: d.createdAt,
    });
  }

  return (
    <div>
      {!hideTabs && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
          <button className={tab === 'a_entregar' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab('a_entregar')}><Truck size={14} /> A entregar</button>
          <button className={tab === 'entregada' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTab('entregada')}><CheckCircle2 size={14} /> Entregadas</button>
        </div>
      )}

      {tab === 'a_entregar' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, marginBottom: 14 }}>
          <div className="card" style={{ padding: 14, borderLeft: '4px solid #FE4806' }}>
            <div style={{ color: '#888', fontSize: 12 }}>Para entregar</div>
            <div style={{ color: '#fff', fontSize: 24, fontWeight: 700 }}>{list.length}</div>
          </div>
          <div className="card" style={{ padding: 14, borderLeft: '4px solid #f87171' }}>
            <div style={{ color: '#888', fontSize: 12 }}>Con 3 días o más de atraso</div>
            <div style={{ color: lateCount ? '#f87171' : '#fff', fontSize: 24, fontWeight: 700 }}>{lateCount}</div>
          </div>
          <div className="card" style={{ padding: 14, borderLeft: '4px solid #a78bfa' }}>
            <div style={{ color: '#888', fontSize: 12 }}>Zonas</div>
            <div style={{ color: '#fff', fontSize: 24, fontWeight: 700 }}>{zones.length}</div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Search size={14} color="#666" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
          <input className="input-field" style={{ paddingLeft: 32 }} placeholder="Buscar cliente, dirección o vendedor..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="input-field" style={{ width: 'auto', flex: '0 1 220px' }} value={zone} onChange={(e) => setZone(e.target.value)} aria-label="Zona">
          <option value="todas">Todas las zonas ({list.length})</option>
          {zones.map(([z, n]) => <option key={z} value={z}>{z} ({n})</option>)}
        </select>
        {tab === 'a_entregar' && (
          <button className="btn-primary" disabled={filtered.length === 0} onClick={() => printHtml(guideHtml(groups))}>
            <Printer size={14} /> Imprimir guía
          </button>
        )}
      </div>

      {error && <div style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{error}</div>}
      {!loaded ? (
        <p style={{ color: '#666' }}>Cargando…</p>
      ) : filtered.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>{tab === 'a_entregar' ? 'No hay ventas para entregar. 🎉' : 'Todavía no hay entregas registradas.'}</p>
      ) : (
        groups.map(([zoneName, items]) => (
          <div key={zoneName} style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 8px', color: '#a78bfa', fontWeight: 700, fontSize: 14, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              <MapPin size={15} /> {zoneName} <span style={{ color: '#666', fontWeight: 400 }}>({items.length})</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {items.map((d) => {
                const days = daysLate(d.createdAt);
                const badge = lateBadge(days);
                return (
                  <div key={d.id} className="card" style={{ padding: 14, borderLeft: `4px solid ${tab === 'a_entregar' ? badge.color : '#4ade80'}` }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                        <div style={{ color: '#fff', fontWeight: 700, fontSize: 15 }}>{d.clientName}</div>
                        {d.address ? (
                          <a href={mapsUrl(d.address)} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#60a5fa', fontSize: 13, textDecoration: 'none' }}>
                            <MapPin size={13} /> {d.address}
                          </a>
                        ) : (
                          <div style={{ color: '#777', fontSize: 13 }}>Sin dirección cargada</div>
                        )}
                        {d.phone && (
                          <div style={{ display: 'flex', gap: 12, marginTop: 4, fontSize: 13 }}>
                            <a href={`tel:${d.phone}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#ddd', textDecoration: 'none' }}><Phone size={13} /> {d.phone}</a>
                            <a href={waUrl(d.phone)} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#4ade80', textDecoration: 'none' }}><MessageCircle size={13} /> WhatsApp</a>
                          </div>
                        )}
                        <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
                          Vendió {d.courierName} · {fmtDate(d.createdAt)}
                          {tab === 'entregada' && d.deliveredAt ? ` · entregada ${fmtDateTime(d.deliveredAt)}${d.deliveredByName ? ` por ${d.deliveredByName}` : ''}` : ''}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        {tab === 'a_entregar' && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 999, fontSize: 12, fontWeight: 600, color: badge.color, background: badge.bg }}>
                            <Clock size={12} /> {badge.label}
                          </span>
                        )}
                        <div style={{ color: '#FE4806', fontWeight: 700, fontSize: 16, marginTop: 6 }}>{fmt(d.amount)}</div>
                        {d.installmentsTotal ? <div style={{ color: '#888', fontSize: 11 }}>en {d.installmentsTotal} cuotas</div> : null}
                      </div>
                    </div>
                    <div style={{ marginTop: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.03)', borderRadius: 6, fontSize: 13, color: '#ccc' }}>
                      {d.items.map((it, i) => (
                        <div key={i}>
                          <b style={{ color: '#fff' }}>{it.quantity}</b> x {it.description}
                          {it.components?.length ? <span style={{ color: '#888' }}> ({it.components.map((c) => `${c.quantity * it.quantity} ${c.description}`).join(', ')})</span> : null}
                        </div>
                      ))}
                    </div>
                    {d.deliveryNotes && <div style={{ color: '#facc15', fontSize: 12, marginTop: 6 }}>Nota: {d.deliveryNotes}</div>}
                    <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      <button className="btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => printOne(d)}><Printer size={13} /> Remito</button>
                      {tab === 'a_entregar' ? (
                        <button className="btn-primary" style={{ padding: '6px 14px', fontSize: 13 }} disabled={busy === d.id} onClick={() => mark(d, 'entregada')}>
                          <CheckCircle2 size={14} /> Marcar entregada
                        </button>
                      ) : (
                        <button className="btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }} disabled={busy === d.id} onClick={() => mark(d, 'a_entregar')}>
                          <RotateCcw size={13} /> Volver a "a entregar"
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
