import { useEffect, useMemo, useState } from 'react';
import { X, Banknote, ShoppingCart, UserRound, Trash2, Phone, IdCard, MapPin, Pencil, Plus, Wallet, Save, CalendarClock, ListOrdered, FileDown } from 'lucide-react';
import {
  createManualSale, createPayment, deletePayment, deleteSale, fetchCatalog, fetchClientStatement, fetchStaffList,
  rescheduleClient, updateClient, updateInstallments, updatePayment, updateSale,
} from '../api';
import InstallmentsList from './InstallmentsList';
import { saleDetail } from './saleDetail';
import MissingAddressBanner from './MissingAddressBanner';
import { arToday } from './dateFormat';
import { buildSearchIndex, searchProducts } from './catalogSearch';
import type { CatalogProduct, ClientAccount, ClientStatement, ClientStatementEntry, PaymentMethod, Staff, StaffRole } from '../types';
import { pesosField, pesosInput } from '../pesos';

// Cuenta corriente de un cliente, a pantalla completa. Se abre desde Cuentas corrientes y desde
// Clientes. Desde acá mismo se registra un cobro y se corrigen los datos del cliente; el
// administrador además corrige ventas (productos, fecha, cuotas) y cobros sin mover stock.

interface Props {
  token: string;
  account: ClientAccount;
  me: { id: string; name: string; role: StaffRole };
  onClose: () => void;
  /** Después de un cambio: recargar las cuentas (saldo, atrasado) y, si hace falta, los datos del cliente. */
  onChanged: (patch?: Partial<ClientAccount>) => void;
}

const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);
const TZ = 'America/Argentina/Buenos_Aires';
const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
const fmtDay = (d: string) => d.split('-').reverse().join('/');
const parseMoney = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'));
const METHODS: { id: PaymentMethod; label: string }[] = [
  { id: 'efectivo', label: 'Efectivo' },
  { id: 'transferencia', label: 'Transferencia' },
  { id: 'cheque', label: 'Cheque' },
  { id: 'echeq', label: 'Echeq' },
  { id: 'otro', label: 'Otro' },
];

function fmtDate(ts: number) {
  return new Date(ts).toLocaleString('es-AR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function addDays(d: string, n: number): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString().slice(0, 10);
}

/** Pantalla encima de la cuenta (para los formularios de corrección). */
function Overlay({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 1100, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', overflowY: 'auto', padding: 'clamp(8px, 3vw, 40px)' }}>
      <div className="card" style={{ width: '100%', maxWidth: 860, background: '#161616', border: '1px solid #333' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <div style={{ color: '#fff', fontWeight: 800, fontSize: 19 }}>{title}</div>
          <button className="btn-secondary" style={{ padding: '7px 12px' }} onClick={onClose}><X size={16} /> Cerrar</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function AccountDetail({ token, account, me, onClose, onChanged }: Props) {
  const [statement, setStatement] = useState<ClientStatement | null>(null);
  const [downloading, setDownloading] = useState(false);

  // Resumen de cuenta en PDF (mismo formato para todos: datos, atrasado, próximos vencimientos y compras).
  async function downloadSummary() {
    if (!statement) return;
    setDownloading(true);
    try {
      const { downloadAccountSummary } = await import('../printAccountSummary');
      await downloadAccountSummary(account, statement);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'No se pudo armar el resumen.');
    } finally {
      setDownloading(false);
    }
  }
  const [mode, setMode] = useState<null | 'cobro' | 'datos' | 'correr'>(null);
  const [editSale, setEditSale] = useState<{ sale: ClientStatementEntry | null; onlyInstallments: boolean } | null>(null);
  const [editPayment, setEditPayment] = useState<ClientStatementEntry | null>(null);
  const [notice, setNotice] = useState('');
  const isAdmin = me.role === 'admin';
  const canCollect = me.role === 'admin' || me.role === 'cobrador' || me.role === 'repartidor' || me.role === 'vendedor';
  // Las cuotas (cantidad, montos, fechas) las acomodan el administrador y el cobrador.
  const canEditInstallments = isAdmin || me.role === 'cobrador';
  // Borrar cobros: admin y cobrador cualquiera; vendedores y repartidores, los que cargaron ellos.
  const canDeletePayment = (p: ClientStatementEntry) => isAdmin || me.role === 'cobrador' || (!!p.courierId && p.courierId === me.id);
  const canEditClient = isAdmin || ((me.role === 'repartidor' || me.role === 'vendedor') && account.sellerId === me.id);

  function loadStatement() {
    fetchClientStatement(token, account.id).then(setStatement).catch(() => setStatement({ sales: [], payments: [] }));
  }

  useEffect(() => {
    let cancelled = false;
    fetchClientStatement(token, account.id)
      .then((s) => { if (!cancelled) setStatement(s); })
      .catch(() => { if (!cancelled) setStatement({ sales: [], payments: [] }); });
    return () => { cancelled = true; };
  }, [token, account.id]);

  function changed(message: string, patch?: Partial<ClientAccount>) {
    setNotice(message);
    loadStatement();
    onChanged(patch);
  }

  async function removePayment(p: ClientStatementEntry): Promise<boolean> {
    if (!confirm(`¿Eliminar el cobro de ${fmt(p.amount)} del ${fmtDay(dayOf(p.createdAt))} de ${account.name}? La cuenta y las cuotas se recalculan.`)) return false;
    try {
      await deletePayment(token, p.id);
      changed(`Cobro de ${fmt(p.amount)} eliminado.`);
      return true;
    } catch (e) {
      alert(e instanceof Error ? e.message : 'No se pudo eliminar el cobro.');
      return false;
    }
  }

  // Cuotas sin pagar, de la más vieja a la más nueva (un cobro general va a la primera).
  const openList = useMemo<OpenInstallment[]>(() => {
    if (!statement) return [];
    const open = statement.sales.flatMap((s) =>
      (s.installments ?? [])
        .filter((i) => i.amount - i.paid > 0.5)
        .map((i) => ({ ...i, total: s.installmentsTotal ?? (s.installments ?? []).length, saleLabel: s.description || (s.items?.[0]?.description ?? 'Venta'), saleDay: dayOf(s.createdAt) }))
    );
    open.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'));
    return open;
  }, [statement]);

  const entries = statement
    ? [
        ...statement.sales.map((s) => ({ ...s, kind: 'venta' as const })),
        ...statement.payments.map((p) => ({ ...p, kind: 'pago' as const })),
      ].sort((a, b) => b.createdAt - a.createdAt)
    : [];

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0b0b0b', zIndex: 1000 }}>
      {/* Cuenta corriente a pantalla completa: hay muchas compras y cuotas para mirar. */}
      <div style={{ width: '100%', height: '100%', overflowY: 'auto', padding: 'clamp(14px, 2.5vw, 36px)', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ color: '#fff', fontWeight: 800, fontSize: 'clamp(22px, 3vw, 34px)', lineHeight: 1.2 }}>{account.name}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 18px', fontSize: 15, marginTop: 8, color: '#aaa' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><MapPin size={14} /> {account.address || 'Sin domicilio'}{account.city ? `, ${account.city}` : ''}</span>
              {account.phone && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><Phone size={14} /> {account.phone}</span>}
              {account.dni && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><IdCard size={14} /> {account.dni}</span>}
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: account.seller ? '#FE4806' : '#666' }}>
                <UserRound size={14} /> {account.seller ? `Asignado a: ${account.seller}` : 'Sin asignar'}
              </span>
            </div>
          </div>
          <button className="btn-secondary" style={{ padding: '10px 18px', flexShrink: 0, fontSize: 15 }} onClick={onClose}><X size={18} /> Cerrar</button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          {canCollect && (
            <button className={mode === 'cobro' ? 'btn-secondary' : 'btn-primary'} style={{ padding: '10px 16px', fontSize: 15 }} onClick={() => { setNotice(''); setMode(mode === 'cobro' ? null : 'cobro'); }}>
              <Wallet size={17} /> Registrar cobro
            </button>
          )}
          {canEditClient && (
            <button className="btn-secondary" style={{ padding: '10px 16px', fontSize: 15 }} onClick={() => { setNotice(''); setMode(mode === 'datos' ? null : 'datos'); }}>
              <Pencil size={16} /> Editar datos del cliente
            </button>
          )}
          {canEditInstallments && openList.length > 0 && (
            <button className="btn-secondary" style={{ padding: '10px 16px', fontSize: 15 }} onClick={() => { setNotice(''); setMode(mode === 'correr' ? null : 'correr'); }}>
              <CalendarClock size={16} /> Correr vencimientos
            </button>
          )}
          <button className="btn-secondary" style={{ padding: '10px 16px', fontSize: 15 }} disabled={!statement || downloading} onClick={() => void downloadSummary()}>
            <FileDown size={16} /> {downloading ? 'Armando el PDF…' : 'Descargar resumen'}
          </button>
          {isAdmin && (
            <button className="btn-secondary" style={{ padding: '10px 16px', fontSize: 15 }} onClick={() => { setNotice(''); setEditSale({ sale: null, onlyInstallments: false }); }}>
              <Plus size={16} /> Cargar venta o deuda (sin stock)
            </button>
          )}
        </div>
        {notice && <div style={{ color: '#4ade80', fontSize: 15, fontWeight: 600, margin: '6px 0 10px' }}>{notice}</div>}

        {mode === 'cobro' && (
          <PaymentForm
            token={token}
            account={account}
            me={me}
            openList={openList}
            onCancel={() => setMode(null)}
            onSaved={(amount) => { setMode(null); changed(`Cobro de ${fmt(amount)} registrado.`); }}
          />
        )}
        {mode === 'correr' && (
          <RescheduleForm
            token={token}
            account={account}
            openList={openList}
            onCancel={() => setMode(null)}
            onSaved={(message) => { setMode(null); changed(message); }}
          />
        )}
        {mode === 'datos' && (
          <ClientDataForm
            token={token}
            account={account}
            onCancel={() => setMode(null)}
            onSaved={(patch) => { setMode(null); changed('Datos del cliente guardados.', patch); }}
          />
        )}

        {mode !== 'datos' && (
          <MissingAddressBanner
            key={account.id}
            token={token}
            client={account}
            canEdit={canEditClient}
            onSaved={(address, city) => onChanged({ address, city: city ?? account.city })}
          />
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14, margin: '8px 0 24px' }}>
          {[
            { label: account.balance < -0.5 ? 'Saldo a favor' : 'Saldo', value: Math.abs(account.balance) > 0.5 ? account.balance : 0, color: account.balance > 0.5 ? '#f87171' : account.balance < -0.5 ? '#4ade80' : '#fff', strong: true },
            { label: 'Atrasado', value: account.overdue, color: account.overdue > 0.5 ? '#f87171' : '#fff' },
            { label: 'Vence esta semana', value: account.dueThisWeek, color: account.dueThisWeek > 0.5 ? '#fbbf24' : '#fff' },
            { label: 'Vendido', value: account.charged, color: '#fff' },
            { label: 'Pagado', value: account.paid, color: '#fff' },
          ].map((s) => (
            <div key={s.label} className="stat-card" style={{ padding: 18, border: s.strong ? '2px solid #FE4806' : undefined }}>
              <div style={{ fontSize: 'clamp(22px, 2.6vw, 32px)', fontWeight: 800, color: s.color }}>{fmt(Math.abs(s.value))}</div>
              <div style={{ fontSize: 14, color: '#999', marginTop: 2 }}>{s.label}</div>
            </div>
          ))}
        </div>
        <div style={{ color: '#ddd', fontSize: 17, fontWeight: 700, marginBottom: 4 }}>Movimientos (compras y cobros, del más nuevo al más viejo)</div>
        <div style={{ color: '#888', fontSize: 13, marginBottom: 12 }}>
          Un cobro general paga primero la cuota más vieja sin pagar; si se elige una cuota, va a esa. Lo que sobra pasa a la siguiente.
        </div>

        {!statement ? (
          <p style={{ color: '#666', fontSize: 13 }}>Cargando movimientos...</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 560px), 1fr))', gap: 10, alignItems: 'start' }}>
            {entries.map((entry) => (
              <div key={`${entry.kind}-${entry.id}`} style={{ padding: '12px 14px', borderRadius: 10, background: '#141414', borderLeft: `4px solid ${entry.kind === 'venta' ? '#f87171' : '#4ade80'}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  {entry.kind === 'venta' ? <ShoppingCart size={18} color="#f87171" /> : <Banknote size={18} color="#4ade80" />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ color: '#fff', fontSize: 15, fontWeight: 600 }}>
                      {entry.kind === 'venta' ? (saleDetail(entry) || 'Venta sin detalle de productos') : `Cobro${entry.method ? ` (${METHODS.find((m) => m.id === entry.method)?.label.toLowerCase() ?? entry.method})` : ''}`}
                    </div>
                    {entry.items && entry.items.length > 0 && (entry.description?.trim() || entry.items.length > 1 || entry.items[0].quantity > 1) && (
                      <div style={{ color: '#bbb', fontSize: 14, marginTop: 3 }}>
                        {entry.items.map((it) => `${it.quantity} × ${it.description} (${fmt(it.unitPrice)} c/u)`).join(' · ')}
                      </div>
                    )}
                    {entry.kind === 'pago' && entry.notes && <div style={{ color: '#9ca3af', fontSize: 13, marginTop: 2 }}>{entry.notes}</div>}
                    <div style={{ color: '#888', fontSize: 13, marginTop: 2 }}>{entry.courierName} · {fmtDate(entry.createdAt)}</div>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 17, color: entry.kind === 'venta' ? '#f87171' : '#4ade80', whiteSpace: 'nowrap' }}>
                    {entry.kind === 'venta' ? '+' : '-'}{fmt(entry.amount)}
                  </div>
                  {isAdmin && entry.kind === 'pago' && (
                    <button className="btn-secondary" style={{ padding: '5px 9px', flexShrink: 0 }} title="Editar cobro" aria-label="Editar cobro"
                      onClick={() => { setNotice(''); setEditPayment(entry); }}>
                      <Pencil size={14} />
                    </button>
                  )}
                  {entry.kind === 'pago' && canDeletePayment(entry) && (
                    <button className="btn-danger" style={{ padding: '6px 10px', flexShrink: 0, fontSize: 13 }} title="Eliminar cobro" aria-label="Eliminar cobro" onClick={() => void removePayment(entry)}>
                      <Trash2 size={14} /> Eliminar
                    </button>
                  )}
                </div>
                {entry.kind === 'venta' && entry.installments && entry.installments.length > 0 && (
                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #222' }}>
                    <InstallmentsList installments={entry.installments} total={entry.installmentsTotal ?? entry.installments.length} detail={saleDetail(entry, { withoutCodes: true }) || undefined} />
                  </div>
                )}
                {entry.kind === 'venta' && (canEditInstallments || isAdmin) && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
                    {canEditInstallments && (
                      <button className="btn-secondary" style={{ padding: '6px 12px', fontSize: 13 }} onClick={() => { setNotice(''); setEditSale({ sale: entry, onlyInstallments: true }); }}>
                        <ListOrdered size={14} /> {entry.installments && entry.installments.length > 0 ? 'Editar cuotas' : 'Armar cuotas'}
                      </button>
                    )}
                    {isAdmin && (
                      <button className="btn-secondary" style={{ padding: '6px 12px', fontSize: 13 }} onClick={() => { setNotice(''); setEditSale({ sale: entry, onlyInstallments: false }); }}>
                        <Pencil size={14} /> Editar venta
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {entries.length === 0 && <p style={{ color: '#666', fontSize: 13 }}>Sin movimientos todavía.</p>}
          </div>
        )}
      </div>

      {editSale && (
        <SaleEditor
          token={token}
          account={account}
          me={me}
          sale={editSale.sale}
          onlyInstallments={editSale.onlyInstallments}
          payments={statement?.payments ?? []}
          canDeletePayment={canDeletePayment}
          onDeletePayment={removePayment}
          onCancel={() => setEditSale(null)}
          onSaved={(message) => { setEditSale(null); changed(message); }}
        />
      )}
      {editPayment && (
        <PaymentEditor
          token={token}
          payment={editPayment}
          onDelete={async () => { if (await removePayment(editPayment)) setEditPayment(null); }}
          onCancel={() => setEditPayment(null)}
          onSaved={(message) => { setEditPayment(null); changed(message); }}
        />
      )}
    </div>
  );
}

// ─── Registrar un cobro ─────────────────────────────────────────────────────────

interface OpenInstallment {
  id: string;
  number: number;
  total: number;
  dueDate?: string;
  amount: number;
  paid: number;
  saleLabel: string;
  saleDay: string;
}

const instLabel = (i: OpenInstallment) =>
  `Cuota ${i.number}/${i.total}${i.dueDate ? ` · vence ${fmtDay(i.dueDate)}` : ''} · debe ${fmt(i.amount - i.paid)} · ${i.saleLabel} (${fmtDay(i.saleDay)})`;

function PaymentForm({ token, account, me, openList, onCancel, onSaved }: {
  token: string;
  account: ClientAccount;
  me: Props['me'];
  openList: OpenInstallment[];
  onCancel: () => void;
  onSaved: (amount: number) => void;
}) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('efectivo');
  const [checkNumber, setCheckNumber] = useState('');
  const [bank, setBank] = useState('');
  const [checkDueDate, setCheckDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [team, setTeam] = useState<Staff[]>([]);
  const [collector, setCollector] = useState(me.id);
  // '' = cobro general (va a la cuota más vieja); si no, el id de la cuota elegida.
  const [target, setTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const isAdmin = me.role === 'admin';
  const chosen = openList.find((i) => i.id === target) ?? null;
  const nextOpen = openList[0] ?? null;

  useEffect(() => {
    if (isAdmin) fetchStaffList(token).then(setTeam).catch(() => setTeam([]));
  }, [isAdmin, token]);

  const value = parseMoney(amount);
  const extra = Number.isFinite(value) && value > 0 ? value - Math.max(account.balance, 0) : 0;
  const isCheck = method === 'cheque' || method === 'echeq';

  async function save() {
    if (!Number.isFinite(value) || value <= 0) {
      setError('Escribí cuánto pagó.');
      return;
    }
    if (isCheck && !checkDueDate) {
      setError('Poné la fecha de cobro del cheque.');
      return;
    }
    const who = isAdmin ? team.find((t) => t.id === collector) ?? { id: me.id, name: me.name } : { id: me.id, name: me.name };
    setSaving(true);
    setError('');
    try {
      await createPayment(token, {
        clientId: account.id,
        clientName: account.name,
        courierId: who.id,
        courierName: who.name,
        amount: Math.round(value * 100) / 100,
        method,
        checkNumber: isCheck && checkNumber.trim() ? checkNumber.trim() : undefined,
        bank: isCheck && bank.trim() ? bank.trim() : undefined,
        checkDueDate: isCheck ? checkDueDate : undefined,
        notes: notes.trim() || undefined,
        installmentId: chosen ? chosen.id : undefined,
      });
      onSaved(value);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo registrar el cobro.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ border: '2px solid #FE4806', marginBottom: 14 }}>
      <div style={{ color: '#fff', fontWeight: 800, fontSize: 17, marginBottom: 10 }}>Registrar cobro a {account.name}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        <div>
          <label>Monto que pagó</label>
          <input className="input-field" inputMode="numeric" autoFocus placeholder="0" value={amount} onChange={(e) => setAmount(pesosInput(e.target.value))} aria-label="Monto del cobro" style={{ fontSize: 18, fontWeight: 700 }} />
        </div>
        <div>
          <label>Forma de pago</label>
          <select className="input-field" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
        {isAdmin && team.length > 0 && (
          <div>
            <label>Quién cobró</label>
            <select className="input-field" value={collector} onChange={(e) => setCollector(e.target.value)}>
              {team.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        )}
        {isCheck && (
          <>
            <div>
              <label>N.º de {method === 'echeq' ? 'echeq' : 'cheque'}</label>
              <input className="input-field" value={checkNumber} onChange={(e) => setCheckNumber(e.target.value)} />
            </div>
            <div>
              <label>Banco</label>
              <input className="input-field" value={bank} onChange={(e) => setBank(e.target.value)} />
            </div>
            <div>
              <label>Fecha de cobro</label>
              <input className="input-field" type="date" value={checkDueDate} onChange={(e) => setCheckDueDate(e.target.value)} />
            </div>
          </>
        )}
        {openList.length > 0 && (
          <div style={{ gridColumn: '1 / -1' }}>
            <label>¿A qué se aplica?</label>
            <select className="input-field" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Aplicar el cobro a">
              <option value="">Cobro general (paga la cuota más vieja sin pagar)</option>
              {openList.map((i) => <option key={i.id} value={i.id}>{instLabel(i)}</option>)}
            </select>
          </div>
        )}
        <div style={{ gridColumn: '1 / -1' }}>
          <label>Nota (opcional)</label>
          <input className="input-field" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
      <div style={{ color: '#bbb', fontSize: 14, marginTop: 10 }}>
        Debe hoy: <b style={{ color: '#fff' }}>{fmt(Math.max(account.balance, 0))}</b>
        {chosen ? (
          <> · Se aplica a la cuota {chosen.number}/{chosen.total}{chosen.dueDate ? ` (vence ${fmtDay(chosen.dueDate)})` : ''}, que debe {fmt(chosen.amount - chosen.paid)}. Si paga más, lo que sobra pasa a la cuota más vieja sin pagar.</>
        ) : nextOpen ? (
          <> · Cobro general: se aplica primero a la cuota {nextOpen.number}/{nextOpen.total}{nextOpen.dueDate ? ` (vence ${fmtDay(nextOpen.dueDate)})` : ''}, que debe {fmt(nextOpen.amount - nextOpen.paid)}. Lo que sobre pasa a la siguiente cuota.</>
        ) : null}
      </div>
      {extra > 0.5 && <div style={{ color: '#4ade80', fontSize: 14, marginTop: 4 }}>Paga {fmt(extra)} más de lo que debe: queda a favor del cliente para la próxima compra.</div>}
      {error && <div style={{ color: '#f87171', fontSize: 14, marginTop: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn-primary" style={{ padding: '10px 18px', fontSize: 15 }} disabled={saving} onClick={() => void save()}>
          <Save size={16} /> {saving ? 'Guardando…' : 'Guardar cobro'}
        </button>
        <button className="btn-secondary" style={{ padding: '10px 18px' }} onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  );
}

// ─── Correr los vencimientos sin pagar ──────────────────────────────────────────

function RescheduleForm({ token, account, openList, onCancel, onSaved }: {
  token: string;
  account: ClientAccount;
  openList: OpenInstallment[];
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const first = openList[0];
  const firstDue = first?.dueDate ?? arToday();
  const [date, setDate] = useState(addDays(arToday() > firstDue ? arToday() : firstDue, 7));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${firstDue}T00:00:00Z`)) / 86400000);
  const weeks = Math.round((days / 7) * 10) / 10;

  async function save() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setError('Elegí la fecha.');
    setSaving(true);
    setError('');
    try {
      const r = await rescheduleClient(token, account.id, date);
      onSaved(`Listo: ${r.moved} cuota${r.moved !== 1 ? 's' : ''} sin pagar corrida${r.moved !== 1 ? 's' : ''}; la próxima vence el ${fmtDay(date)}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron correr las cuotas.');
    } finally {
      setSaving(false);
    }
  }

  if (!first) return null;
  return (
    <div className="card" style={{ border: '2px solid #a78bfa', marginBottom: 14 }}>
      <div style={{ color: '#fff', fontWeight: 800, fontSize: 17, marginBottom: 4 }}>Correr los vencimientos de {account.name}</div>
      <div style={{ color: '#bbb', fontSize: 14, marginBottom: 10 }}>
        Tiene {openList.length} cuota{openList.length !== 1 ? 's' : ''} sin pagar. La próxima es la {first.number}/{first.total}, que vence el <b style={{ color: '#fff' }}>{fmtDay(firstDue)}</b>.
        Elegí cuándo empieza a pagar: esa cuota pasa a esa fecha y las demás sin pagar se corren lo mismo. Las pagadas no se tocan.
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div>
          <label>Empieza a pagar el</label>
          <input className="input-field" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Nueva fecha de la próxima cuota" />
        </div>
        {[{ l: '+1 semana', d: 7 }, { l: '+2 semanas', d: 14 }, { l: '+1 mes', d: 30 }].map((q) => (
          <button key={q.l} className="btn-secondary" style={{ padding: '8px 12px' }} onClick={() => setDate(addDays(firstDue, q.d))}>{q.l}</button>
        ))}
        <button className="btn-secondary" style={{ padding: '8px 12px' }} onClick={() => setDate(addDays(arToday(), 7))}>Desde la semana que viene</button>
      </div>
      <div style={{ color: days === 0 ? '#888' : '#c4b5fd', fontSize: 14, marginTop: 10 }}>
        {days === 0 ? 'Es la misma fecha: no cambia nada.' : `Las ${openList.length} cuotas sin pagar se corren ${Math.abs(days)} días (${Math.abs(weeks)} semana${Math.abs(weeks) === 1 ? '' : 's'}) ${days > 0 ? 'para adelante' : 'para atrás'}.`}
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 14, marginTop: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn-primary" style={{ padding: '10px 18px' }} disabled={saving || days === 0} onClick={() => void save()}>
          <CalendarClock size={16} /> {saving ? 'Guardando…' : 'Correr cuotas'}
        </button>
        <button className="btn-secondary" style={{ padding: '10px 18px' }} onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  );
}

// ─── Datos del cliente (ninguno obligatorio) ───────────────────────────────────

function ClientDataForm({ token, account, onCancel, onSaved }: {
  token: string;
  account: ClientAccount;
  onCancel: () => void;
  onSaved: (patch: Partial<ClientAccount>) => void;
}) {
  const sinDomicilio = (account.address ?? '').trim().toLowerCase() === 'sin domicilio';
  const [phone, setPhone] = useState(account.phone ?? '');
  const [address, setAddress] = useState(sinDomicilio ? '' : account.address ?? '');
  const [city, setCity] = useState(account.city ?? '');
  const [dni, setDni] = useState(account.dni ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setSaving(true);
    setError('');
    const patch = {
      phone: phone.trim(),
      // Si la dejan vacía y figuraba "Sin domicilio", queda como estaba.
      address: address.trim() || (sinDomicilio ? account.address : ''),
      city: city.trim() || null,
      dni: dni.trim() || null,
    };
    try {
      await updateClient(token, account.id, patch);
      onSaved(patch);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron guardar los datos.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ border: '1px solid #444', marginBottom: 14 }}>
      <div style={{ color: '#fff', fontWeight: 800, fontSize: 17, marginBottom: 4 }}>Datos de {account.name}</div>
      <div style={{ color: '#888', fontSize: 13, marginBottom: 10 }}>Completá lo que tengas; se puede guardar con datos vacíos.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
        <div>
          <label>Teléfono</label>
          <input className="input-field" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Teléfono" />
        </div>
        <div>
          <label>Domicilio</label>
          <input className="input-field" placeholder="Calle y número" value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Domicilio" />
        </div>
        <div>
          <label>Ciudad</label>
          <input className="input-field" maxLength={80} value={city} onChange={(e) => setCity(e.target.value)} aria-label="Ciudad del cliente" />
        </div>
        <div>
          <label>DNI / CUIT</label>
          <input className="input-field" inputMode="numeric" maxLength={20} value={dni} onChange={(e) => setDni(e.target.value)} aria-label="DNI" />
        </div>
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 14, marginTop: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn-primary" style={{ padding: '10px 18px' }} disabled={saving} onClick={() => void save()}>
          <Save size={16} /> {saving ? 'Guardando…' : 'Guardar datos'}
        </button>
        <button className="btn-secondary" style={{ padding: '10px 18px' }} onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  );
}

// ─── Corregir o cargar una venta (solo admin, sin mover stock) ─────────────────

interface Row { code: string; description: string; quantity: string; unitPrice: string }
interface InstRow { id?: string; amount: string; dueDate: string; paid: number; payments: { paymentId: string; amount: number; createdAt: number }[] }

function SaleEditor({ token, account, me, sale, onlyInstallments = false, payments, canDeletePayment, onDeletePayment, onCancel, onSaved }: {
  token: string;
  account: ClientAccount;
  me: Props['me'];
  sale: ClientStatementEntry | null;
  /** Solo las cuotas (cobrador, o "Editar cuotas"): no se tocan productos, fecha ni total. */
  onlyInstallments?: boolean;
  payments: ClientStatementEntry[];
  canDeletePayment: (p: ClientStatementEntry) => boolean;
  onDeletePayment: (p: ClientStatementEntry) => Promise<boolean>;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [date, setDate] = useState(sale ? dayOf(sale.createdAt) : arToday());
  const [description, setDescription] = useState(sale?.description ?? '');
  const [rows, setRows] = useState<Row[]>(
    (sale?.items ?? []).map((it) => ({ code: it.code ?? '', description: it.description, quantity: String(it.quantity), unitPrice: pesosField(it.unitPrice) }))
  );
  const [amount, setAmount] = useState(sale && !(sale.items ?? []).length ? pesosField(sale.amount) : '');
  const [inst, setInst] = useState<InstRow[]>((sale?.installments ?? []).map((i) => ({
    id: i.id, amount: pesosField(Number(i.amount) || 0), dueDate: i.dueDate ?? '', paid: Number(i.paid) || 0,
    payments: (i.payments ?? []).map((p) => ({ ...p, amount: Number(p.amount) })),
  })));
  const [genCount, setGenCount] = useState(String(Math.max(2, (sale?.installments ?? []).length || 4)));
  const [genFreq, setGenFreq] = useState<'semanal' | 'quincenal' | 'mensual'>('semanal');
  const [genFirst, setGenFirst] = useState(sale?.installments?.[0]?.dueDate ?? addDays(arToday(), 7));
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!onlyInstallments) fetchCatalog(token).then(setCatalog).catch(() => setCatalog([]));
  }, [token, onlyInstallments]);
  const index = useMemo(() => buildSearchIndex(catalog), [catalog]);
  const suggestions = useMemo(() => (query.trim().length >= 2 ? searchProducts(catalog, index, query, { limit: 8 }) : []), [catalog, index, query]);

  const lines = rows.map((r) => ({ ...r, q: parseInt(r.quantity, 10), p: parseMoney(r.unitPrice) }));
  const total = onlyInstallments && sale
    ? sale.amount
    : rows.length
    ? Math.round(lines.reduce((s, l) => s + (Number.isFinite(l.q) && Number.isFinite(l.p) ? l.q * l.p : 0), 0))
    : Math.round(parseMoney(amount) || 0);
  const instTotal = Math.round(inst.reduce((s, i) => s + (parseMoney(i.amount) || 0), 0));
  const diff = Math.round(total - instTotal);

  function setRow(i: number, patch: Partial<Row>) {
    setRows((prev) => prev.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  }

  function addProduct(p: CatalogProduct) {
    setRows((prev) => [...prev, { code: p.code, description: p.description, quantity: '1', unitPrice: pesosField(p.unitPrice) }]);
    setQuery('');
  }

  function generate() {
    // Cuotas en pesos enteros (sin puntos ni comas): todas iguales y la última se lleva el resto.
    const n = Math.min(120, Math.max(1, parseInt(genCount, 10) || 1));
    const pesos = Math.round(total);
    const base = Math.floor(pesos / n);
    setInst(Array.from({ length: n }, (_, i) => ({
      paid: 0,
      payments: [],
      amount: pesosField(i === n - 1 ? pesos - base * (n - 1) : base),
      dueDate: genFreq === 'mensual' ? addMonths(genFirst, i) : addDays(genFirst, i * (genFreq === 'quincenal' ? 14 : 7)),
    })));
  }

  function fixLast() {
    if (!inst.length) return;
    setInst((prev) => prev.map((r, k) => (k === prev.length - 1 ? { ...r, amount: pesosField((parseMoney(r.amount) || 0) + diff) } : r)));
  }

  async function saveInstallments() {
    if (!sale) return;
    for (const i of inst) {
      if (!(parseMoney(i.amount) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(i.dueDate)) return setError('Cada cuota necesita un monto y una fecha.');
    }
    if (inst.length && Math.abs(diff) > 1) return setError(`Las cuotas suman ${fmt(instTotal)} y la venta ${fmt(total)}. Ajustalas para que den lo mismo (podés usar "Ajustar la última cuota").`);
    setSaving(true);
    setError('');
    try {
      await updateInstallments(token, sale.id, inst.map((i) => ({ id: i.id, amount: Math.round(parseMoney(i.amount)), dueDate: i.dueDate })));
      onSaved(inst.length ? `Cuotas guardadas: ${inst.length}, la primera vence el ${fmtDay(inst[0].dueDate)}.` : 'La venta quedó sin cuotas.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron guardar las cuotas.');
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (onlyInstallments) return saveInstallments();
    for (const l of lines) {
      if (!l.description.trim()) return setError('Hay un producto sin descripción.');
      if (!Number.isInteger(l.q) || l.q <= 0) return setError(`Revisá la cantidad de "${l.description}".`);
      if (!Number.isFinite(l.p) || l.p < 0) return setError(`Revisá el precio de "${l.description}".`);
    }
    if (total <= 0) return setError(rows.length ? 'El total tiene que ser mayor a cero.' : 'Escribí el monto o agregá productos.');
    for (const i of inst) {
      if (!(parseMoney(i.amount) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(i.dueDate)) return setError('Cada cuota necesita un monto y una fecha.');
    }
    if (inst.length && Math.abs(diff) > 1) return setError(`Las cuotas suman ${fmt(instTotal)} y la venta ${fmt(total)}. Ajustalas para que den lo mismo.`);
    const edit = {
      description: description.trim() || null,
      date,
      items: lines.map((l) => ({ code: l.code.trim() || null, description: l.description.trim(), quantity: l.q, unitPrice: l.p })),
      amount: rows.length ? undefined : total,
      installments: inst.map((i) => ({ id: i.id, amount: Math.round(parseMoney(i.amount)), dueDate: i.dueDate })),
    };
    setSaving(true);
    setError('');
    try {
      let id = sale?.id;
      if (!id) {
        const seller = account.sellerId && account.seller ? { id: account.sellerId, name: account.seller } : { id: me.id, name: me.name };
        id = await createManualSale(token, {
          clientId: account.id,
          clientName: account.name,
          courierId: seller.id,
          courierName: seller.name,
          date,
          description: edit.description ?? undefined,
          items: edit.items.length
            ? edit.items.map((it) => ({ code: it.code ?? undefined, description: it.description, quantity: it.quantity, unitPrice: it.unitPrice, subtotal: Math.round(it.quantity * it.unitPrice * 100) / 100 }))
            : [{ description: edit.description || 'Deuda cargada a mano', quantity: 1, unitPrice: total, subtotal: total }],
        });
      }
      await updateSale(token, id, edit);
      onSaved(sale ? 'Venta corregida (el stock no se tocó).' : `Venta de ${fmt(total)} cargada (sin mover stock).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la venta.');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!sale || !confirm(`¿Eliminar esta venta de ${fmt(sale.amount)}? Lo que había descontado de stock vuelve al negocio o a la camioneta.`)) return;
    setSaving(true);
    try {
      await deleteSale(token, sale.id);
      onSaved('Venta eliminada.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo eliminar la venta.');
      setSaving(false);
    }
  }

  return (
    <Overlay title={onlyInstallments ? `Cuotas de ${account.name}` : sale ? 'Editar venta' : `Cargar venta o deuda a ${account.name}`} onClose={onCancel}>
      {onlyInstallments && sale ? (
        <div style={{ background: '#111', borderRadius: 10, padding: '10px 12px', marginBottom: 6 }}>
          <div style={{ color: '#fff', fontWeight: 700 }}>{sale.description || 'Venta'} · {fmtDay(dayOf(sale.createdAt))}</div>
          {sale.items && sale.items.length > 0 && <div style={{ color: '#aaa', fontSize: 13, marginTop: 2 }}>{sale.items.map((it) => `${it.quantity} × ${it.description}`).join(' · ')}</div>}
          <div style={{ color: '#FE4806', fontWeight: 800, fontSize: 18, marginTop: 4 }}>Total de la venta: {fmt(total)}</div>
          <div style={{ color: '#9ca3af', fontSize: 13, marginTop: 4 }}>
            Cambiá la cantidad de cuotas, los montos o las fechas, o eliminá las que sobran. Cada cuota conserva lo que ya tenía pagado.
          </div>
        </div>
      ) : (
      <>
      <div style={{ color: '#fbbf24', fontSize: 13, marginBottom: 12 }}>Lo que cambies acá corrige la cuenta corriente y no toca el stock.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
        <div>
          <label>Fecha de la venta</label>
          <input className="input-field" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Fecha de la venta" />
        </div>
        <div>
          <label>Descripción (opcional)</label>
          <input className="input-field" value={description} onChange={(e) => setDescription(e.target.value)} aria-label="Descripción de la venta" />
        </div>
      </div>

      <div style={{ color: '#fff', fontWeight: 700, fontSize: 15, margin: '16px 0 8px' }}>Productos</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {rows.map((r, i) => (
          <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(60px, 0.7fr) minmax(90px, 1.2fr) auto', gap: 6, alignItems: 'center' }}>
            <input className="input-field" value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} aria-label={`Producto ${i + 1}`} />
            <input className="input-field" inputMode="numeric" value={r.quantity} onChange={(e) => setRow(i, { quantity: e.target.value })} aria-label={`Cantidad ${i + 1}`} />
            <input className="input-field" inputMode="numeric" value={r.unitPrice} onChange={(e) => setRow(i, { unitPrice: pesosInput(e.target.value) })} aria-label={`Precio ${i + 1}`} />
            <button className="btn-danger" style={{ padding: '6px 9px' }} aria-label={`Quitar producto ${i + 1}`} onClick={() => setRows((prev) => prev.filter((_, k) => k !== i))}><Trash2 size={14} /></button>
          </div>
        ))}
        {rows.length > 0 && <div style={{ color: '#777', fontSize: 12 }}>Producto · cantidad · precio unitario</div>}
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
        <input className="input-field" style={{ flex: '1 1 260px' }} placeholder="Buscar producto del catálogo para agregar…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar producto para agregar" />
        <button className="btn-secondary" onClick={() => setRows((prev) => [...prev, { code: '', description: '', quantity: '1', unitPrice: '' }])}><Plus size={14} /> Renglón a mano</button>
      </div>
      {suggestions.length > 0 && (
        <div className="card" style={{ padding: 6, marginTop: 6, maxHeight: 240, overflowY: 'auto' }}>
          {suggestions.map((p) => (
            <div key={p.code} onClick={() => addProduct(p)} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '8px 10px', borderRadius: 6, cursor: 'pointer' }}
              onMouseEnter={(e) => (e.currentTarget.style.background = '#2d2d2d')} onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}>
              <span style={{ color: '#fff', fontSize: 13 }}>{p.description}</span>
              <span style={{ color: '#FE4806', fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap' }}>{fmt(p.unitPrice)}</span>
            </div>
          ))}
        </div>
      )}
      {rows.length === 0 && (
        <div style={{ marginTop: 10, maxWidth: 280 }}>
          <label>Sin productos: monto de la deuda</label>
          <input className="input-field" inputMode="numeric" value={amount} onChange={(e) => setAmount(pesosInput(e.target.value))} aria-label="Monto de la deuda" />
        </div>
      )}
      <div style={{ textAlign: 'right', color: '#FE4806', fontWeight: 800, fontSize: 20, marginTop: 10 }}>Total: {fmt(total)}</div>
      </>
      )}

      <div style={{ color: '#fff', fontWeight: 700, fontSize: 15, margin: '14px 0 8px' }}>Cuotas</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ width: 90 }}>
          <label>Cantidad</label>
          <input className="input-field" inputMode="numeric" value={genCount} onChange={(e) => setGenCount(e.target.value)} aria-label="Cantidad de cuotas" />
        </div>
        <div>
          <label>Cada</label>
          <select className="input-field" value={genFreq} onChange={(e) => setGenFreq(e.target.value as typeof genFreq)}>
            <option value="semanal">semana</option>
            <option value="quincenal">15 días</option>
            <option value="mensual">mes</option>
          </select>
        </div>
        <div>
          <label>Primera cuota</label>
          <input className="input-field" type="date" value={genFirst} onChange={(e) => setGenFirst(e.target.value)} aria-label="Fecha de la primera cuota" />
        </div>
        <button className="btn-secondary" onClick={generate}>Armar cuotas iguales</button>
        {inst.length > 0 && <button className="btn-secondary" onClick={() => setInst([])}>Sin cuotas</button>}
      </div>
      {inst.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
          <div style={{ color: '#9ca3af', fontSize: 13 }}>
            Cada cuota muestra si está pagada y con qué cobro. Con el tacho <b>Eliminar</b> sacás una cuota; con el tacho chico de un cobro, borrás ese cobro.
            Si borrás una cuota que tenía plata pagada, esa plata pasa a la próxima cuota sin pagar.
          </div>
          {inst.map((r, i) => {
            const amt = parseMoney(r.amount) || 0;
            const st = r.paid <= 0.5 ? null : r.paid >= amt - 0.5 ? 'pagada' : 'parcial';
            return (
              <div key={r.id ?? `n${i}`} style={{ background: '#151515', border: `1px solid ${st === 'pagada' ? '#166534' : st === 'parcial' ? '#854d0e' : '#262626'}`, borderRadius: 10, padding: 8 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '50px minmax(0, 1fr) minmax(0, 1fr) auto', gap: 6, alignItems: 'center' }}>
                  <span style={{ color: '#ccc', fontSize: 14, fontWeight: 700 }}>{i + 1}/{inst.length}</span>
                  <input className="input-field" inputMode="numeric" placeholder="Monto" value={r.amount} onChange={(e) => setInst((prev) => prev.map((x, k) => (k === i ? { ...x, amount: pesosInput(e.target.value) } : x)))} aria-label={`Monto cuota ${i + 1}`} />
                  <input className="input-field" type="date" value={r.dueDate} onChange={(e) => setInst((prev) => prev.map((x, k) => (k === i ? { ...x, dueDate: e.target.value } : x)))} aria-label={`Vencimiento cuota ${i + 1}`} />
                  <button className="btn-danger" style={{ padding: '7px 11px', fontSize: 13 }} aria-label={`Eliminar cuota ${i + 1}`}
                    onClick={() => {
                      if (r.paid > 0.5 && !confirm(`La cuota ${i + 1} tiene ${fmt(r.paid)} pagados. Si la eliminás, esa plata pasa a la próxima cuota sin pagar. Si el cobro no corresponde, borrá el cobro en vez de la cuota. ¿Eliminar la cuota igual?`)) return;
                      setInst((prev) => prev.filter((_, k) => k !== i));
                    }}>
                    <Trash2 size={14} /> Eliminar
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 6, fontSize: 13 }}>
                  {st === 'pagada' && <span style={{ color: '#4ade80', fontWeight: 700 }}>Pagada</span>}
                  {st === 'parcial' && <span style={{ color: '#fbbf24', fontWeight: 700 }}>Pagó {fmt(r.paid)} · debe {fmt(amt - r.paid)}</span>}
                  {!st && <span style={{ color: '#888' }}>{r.id ? 'Sin pagar' : 'Cuota nueva'}</span>}
                  {r.payments.map((pp) => {
                    const pay = payments.find((x) => x.id === pp.paymentId);
                    return (
                      <span key={pp.paymentId} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#0f2a1a', color: '#bbf7d0', borderRadius: 999, padding: '3px 4px 3px 10px' }}>
                        {fmt(pp.amount)} del cobro del {fmtDay(dayOf(pp.createdAt))}{pay && Math.abs(pay.amount - pp.amount) > 0.5 ? ` (de ${fmt(pay.amount)})` : ''}
                        {pay && canDeletePayment(pay) && (
                          <button className="btn-danger" style={{ padding: '2px 6px', borderRadius: 999 }} title="Eliminar este cobro" aria-label={`Eliminar cobro del ${fmtDay(dayOf(pp.createdAt))}`}
                            onClick={async () => {
                              if (!(await onDeletePayment(pay))) return;
                              // Lo sacamos de todas las cuotas en pantalla (puede estar repartido en varias).
                              setInst((prev) => prev.map((x) => {
                                const part = x.payments.find((y) => y.paymentId === pay.id);
                                return part ? { ...x, paid: Math.max(0, x.paid - part.amount), payments: x.payments.filter((y) => y.paymentId !== pay.id) } : x;
                              }));
                            }}>
                            <Trash2 size={12} />
                          </button>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <button className="btn-secondary" style={{ alignSelf: 'flex-start' }} onClick={() => setInst((prev) => [...prev, { paid: 0, payments: [], amount: '', dueDate: prev.length ? addDays(prev[prev.length - 1].dueDate || arToday(), 7) : genFirst }])}>
            <Plus size={14} /> Agregar cuota
          </button>
          <div style={{ fontSize: 14, color: Math.abs(diff) > 1 ? '#f87171' : '#4ade80' }}>
            Las cuotas suman {fmt(instTotal)}{Math.abs(diff) > 1 ? (diff > 0 ? ` · faltan ${fmt(diff)} para llegar al total` : ` · se pasan ${fmt(-diff)} del total`) : ' · coincide con el total'}
            {Math.abs(diff) > 1 && <button className="btn-secondary" style={{ marginLeft: 8, padding: '3px 9px', fontSize: 12 }} onClick={fixLast}>Ajustar la última cuota</button>}
          </div>
        </div>
      )}
      {inst.length === 0 && <div style={{ color: '#888', fontSize: 13, marginTop: 6 }}>Sin cuotas: se debe entera desde la fecha de la venta.</div>}

      {error && <div style={{ color: '#f87171', fontSize: 14, marginTop: 10 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
        <button className="btn-primary" style={{ padding: '10px 18px', fontSize: 15 }} disabled={saving} onClick={() => void save()}>
          <Save size={16} /> {saving ? 'Guardando…' : 'Guardar'}
        </button>
        <button className="btn-secondary" style={{ padding: '10px 18px' }} onClick={onCancel}>Cancelar</button>
        {sale && !onlyInstallments && <button className="btn-danger" style={{ padding: '10px 18px', marginLeft: 'auto' }} disabled={saving} onClick={() => void remove()}><Trash2 size={15} /> Eliminar venta</button>}
      </div>
    </Overlay>
  );
}

// ─── Corregir un cobro (solo admin) ─────────────────────────────────────────────

function PaymentEditor({ token, payment, onDelete, onCancel, onSaved }: {
  token: string;
  payment: ClientStatementEntry;
  onDelete: () => void;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [amount, setAmount] = useState(pesosField(payment.amount));
  const [method, setMethod] = useState<PaymentMethod>(payment.method ?? 'efectivo');
  const [date, setDate] = useState(dayOf(payment.createdAt));
  const [notes, setNotes] = useState(payment.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    const value = parseMoney(amount);
    if (!Number.isFinite(value) || value <= 0) return setError('Escribí el monto del cobro.');
    setSaving(true);
    setError('');
    try {
      // La forma de pago solo se manda si cambió: así no se borran los datos de un cheque.
      await updatePayment(token, payment.id, {
        amount: Math.round(value * 100) / 100,
        ...(method !== payment.method ? { method } : {}),
        date,
        notes: notes.trim() || null,
      });
      onSaved('Cobro corregido.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo corregir el cobro.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Overlay title="Editar cobro" onClose={onCancel}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        <div>
          <label>Monto</label>
          <input className="input-field" inputMode="numeric" value={amount} onChange={(e) => setAmount(pesosInput(e.target.value))} aria-label="Monto del cobro a corregir" />
        </div>
        <div>
          <label>Forma de pago</label>
          <select className="input-field" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
        <div>
          <label>Fecha</label>
          <input className="input-field" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Fecha del cobro" />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label>Nota</label>
          <input className="input-field" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 14, marginTop: 10 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button className="btn-primary" style={{ padding: '10px 18px' }} disabled={saving} onClick={() => void save()}><Save size={16} /> {saving ? 'Guardando…' : 'Guardar'}</button>
        <button className="btn-secondary" style={{ padding: '10px 18px' }} onClick={onCancel}>Cancelar</button>
        <button className="btn-danger" style={{ padding: '10px 18px', marginLeft: 'auto' }} disabled={saving} onClick={onDelete}><Trash2 size={15} /> Eliminar cobro</button>
      </div>
    </Overlay>
  );
}
