import { useEffect, useMemo, useState } from 'react';
import { Plus, Search, Edit2, Trash2, Building2, User, UserRound, Users, MapPin, Wallet, IdCard, AlertTriangle, BookOpen } from 'lucide-react';
import { assignClients, createClient, deleteClient, fetchClientAccounts, fetchClients, fetchStaffList, fetchZones, subscribeClients, updateClient } from '../api';
import AccountDetail from './AccountDetail';
import type { ClientAccount, FieldClient, FieldClientType, Staff, Zone } from '../types';

interface Props {
  token: string;
  canDelete: boolean;
  /**
   * Usuario actual cuando es repartidor/vendedor/cobrador: el servidor le manda solo sus clientes y los que
   * crea quedan asignados a él. Sin esto (admin) se ven todos y se asignan.
   */
  mineId?: string;
  /** Solo mirar (cobrador): sin alta ni edición. */
  readOnly?: boolean;
  /** Quién usa la pantalla: para abrir la cuenta corriente de cada cliente desde acá. */
  me?: Staff;
}

const PAGE = 100;

type Filter = 'todos' | FieldClientType;
type BulkField = 'seller' | 'collector' | 'zone';

const emptyForm = () => ({
  name: '',
  address: '',
  city: '',
  phone: '',
  dni: '',
  notes: '',
  type: 'cliente' as FieldClientType,
  sellerId: '',
  collectorId: '',
  zoneId: '',
});
/** Qué datos obligatorios le faltan a un cliente (DNI/CUIT, teléfono, domicilio y ciudad). */
function missingData(c: { dni?: string | null; phone?: string | null; address?: string | null; city?: string | null }): string[] {
  const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').length;
  const out: string[] = [];
  if (digits(c.dni) < 7) out.push('DNI');
  if (digits(c.phone) < 6) out.push('teléfono');
  const addr = (c.address ?? '').trim();
  if (!addr || addr.toLowerCase() === 'sin domicilio') out.push('domicilio');
  if (!(c.city ?? '').trim()) out.push('ciudad');
  return out;
}

const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);

export default function ClientesPanel({ token, canDelete, mineId, readOnly = false, me }: Props) {
  const isAdmin = !mineId;
  const [clients, setClients] = useState<FieldClient[]>([]);
  const [accounts, setAccounts] = useState<Map<string, ClientAccount>>(new Map());
  const [openAccount, setOpenAccount] = useState<ClientAccount | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  // Admin: 'todos', 'sin' (sin asignar) o el id de un repartidor/vendedor.
  const [sellerFilter, setSellerFilter] = useState<string>('todos');
  // 'todas', 'sin' (sin zona) o el id de una zona.
  const [zoneFilter, setZoneFilter] = useState<string>('todas');
  const [filter, setFilter] = useState<Filter>('todos');
  const [onlyIncomplete, setOnlyIncomplete] = useState(false);
  const [search, setSearch] = useState('');
  const filterKey = `${search}|${filter}|${sellerFilter}|${zoneFilter}|${onlyIncomplete}`;
  const [page, setPage] = useState({ key: filterKey, size: PAGE });
  const limit = page.key === filterKey ? page.size : PAGE;
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<FieldClient | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [error, setError] = useState('');
  const [bulkField, setBulkField] = useState<BulkField>('seller');
  const [bulkTo, setBulkTo] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => subscribeClients(token, setClients), [token]);
  useEffect(() => {
    if (isAdmin) fetchStaffList(token).then(setStaff).catch(() => {});
    fetchZones(token).then((r) => setZones(r.zones)).catch(() => {});
  }, [token, isAdmin]);

  useEffect(() => {
    let cancelled = false;
    fetchClientAccounts(token)
      .then((rows: ClientAccount[]) => {
        if (!cancelled) setAccounts(new Map(rows.map((a) => [a.id, a])));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, clients.length]);

  function reloadAccounts() {
    fetchClientAccounts(token).then((rows) => {
      setAccounts(new Map(rows.map((a) => [a.id, a])));
      setOpenAccount((cur) => (cur ? rows.find((r) => r.id === cur.id) ?? cur : cur));
    }).catch(() => {});
  }

  function refresh() {
    fetchClients(token).then(setClients).catch(() => {});
  }

  // A quién se pueden asignar: repartidores y vendedores activos; cobradores aparte.
  const assignable = useMemo(
    () => staff.filter((s) => s.role === 'repartidor' || s.role === 'vendedor').sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [staff]
  );
  const collectors = useMemo(() => staff.filter((s) => s.role === 'cobrador').sort((a, b) => a.name.localeCompare(b.name, 'es')), [staff]);
  const activeZones = useMemo(() => zones.filter((z) => z.active).sort((a, b) => a.name.localeCompare(b.name, 'es')), [zones]);
  const sellers = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const c of clients) {
      if (!c.sellerId) continue;
      const e = map.get(c.sellerId) ?? { id: c.sellerId, name: c.sellerName ?? c.sellerId, count: 0 };
      e.count += 1;
      map.set(c.sellerId, e);
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [clients]);
  const unassigned = useMemo(() => clients.filter((c) => !c.sellerId).length, [clients]);
  const incompleteCount = useMemo(() => clients.filter((c) => missingData(c).length > 0).length, [clients]);
  const zoneCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of clients) m.set(c.zoneId ?? '', (m.get(c.zoneId ?? '') ?? 0) + 1);
    return m;
  }, [clients]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return clients
      .filter((c) => filter === 'todos' || c.type === filter)
      .filter((c) => !isAdmin || sellerFilter === 'todos' || (sellerFilter === 'sin' ? !c.sellerId : c.sellerId === sellerFilter))
      .filter((c) => zoneFilter === 'todas' || (zoneFilter === 'sin' ? !c.zoneId : c.zoneId === zoneFilter))
      .filter((c) => !onlyIncomplete || missingData(c).length > 0)
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.address.toLowerCase().includes(q) ||
          (c.city ?? '').toLowerCase().includes(q) ||
          (c.phone ?? '').includes(q) ||
          (qDigits !== '' && (c.dni ?? '').replace(/\D/g, '').includes(qDigits)) ||
          (c.notes ?? '').toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [clients, filter, search, sellerFilter, zoneFilter, isAdmin, onlyIncomplete]);

  const visible = filtered.slice(0, limit);
  const listFiltered = isAdmin && (sellerFilter !== 'todos' || zoneFilter !== 'todas' || search.trim() !== '' || filter !== 'todos' || onlyIncomplete);

  function openAdd() {
    setEditing(null);
    setForm({
      ...emptyForm(),
      sellerId: isAdmin && sellerFilter !== 'todos' && sellerFilter !== 'sin' ? sellerFilter : '',
      zoneId: zoneFilter !== 'todas' && zoneFilter !== 'sin' ? zoneFilter : '',
    });
    setShowForm(true);
    setError('');
  }

  function openEdit(c: FieldClient) {
    setEditing(c);
    setForm({
      name: c.name,
      address: c.address === 'Sin domicilio' ? '' : c.address,
      city: c.city ?? '',
      phone: c.phone ?? '',
      dni: c.dni ?? '',
      notes: c.notes ?? '',
      type: c.type,
      sellerId: c.sellerId ?? '',
      collectorId: c.collectorId ?? '',
      zoneId: c.zoneId ?? '',
    });
    setShowForm(true);
    setError('');
  }

  async function save() {
    if (!form.name.trim()) {
      setError('Falta el nombre.');
      return;
    }
    // Solo el nombre es obligatorio: el resto se completa cuando se tenga.
    const { sellerId, collectorId, zoneId, dni, city, ...data } = form;
    // Solo el admin asigna vendedor y cobrador; a un vendedor el servidor le asigna siempre sus propios clientes.
    const assignment = isAdmin ? { sellerId: sellerId || null, collectorId: collectorId || null } : {};
    // Un vendedor que crea un cliente sin elegir zona: el servidor le pone la suya.
    const zone = zoneId ? { zoneId } : editing || isAdmin ? { zoneId: null } : {};
    const payload = { ...data, dni: dni.trim() || null, city: city.trim() || null, ...zone, ...assignment };
    try {
      if (editing) {
        await updateClient(token, editing.id, payload);
      } else {
        const id = `cl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        await createClient(token, { id, ...payload });
      }
      setShowForm(false);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    }
  }

  async function remove(c: FieldClient) {
    if (!confirm(`¿Eliminar a ${c.name}?`)) return;
    await deleteClient(token, c.id);
    refresh();
  }

  const bulkOptions =
    bulkField === 'seller'
      ? assignable.map((s) => ({ id: s.id, name: s.name }))
      : bulkField === 'collector'
        ? collectors.map((s) => ({ id: s.id, name: s.name }))
        : activeZones.map((z) => ({ id: z.id, name: z.name }));
  const BULK_NONE: Record<BulkField, string> = { seller: 'Nadie (sin asignar)', collector: 'Sin cobrador', zone: 'Sin zona' };
  const BULK_WHAT: Record<BulkField, string> = { seller: 'vendedor/repartidor', collector: 'cobrador', zone: 'zona' };

  async function bulkAssign() {
    if (bulkTo === null) return;
    const target = bulkTo === '' ? BULK_NONE[bulkField].toLowerCase() : bulkOptions.find((s) => s.id === bulkTo)?.name ?? bulkTo;
    if (!confirm(`¿Poner ${BULK_WHAT[bulkField]} "${target}" a los ${filtered.length} clientes de esta lista?`)) return;
    try {
      const r = await assignClients(token, filtered.map((c) => c.id), bulkTo || null, bulkField);
      setNotice(`Listo: ${r.updated} clientes con ${BULK_WHAT[bulkField]} "${target}".`);
      setBulkTo(null);
      refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'No se pudo asignar.');
    }
  }

  return (
    <div>
      {!isAdmin && (
        <p style={{ color: '#888', fontSize: 13, margin: '0 0 12px' }}>
          {readOnly
            ? `Ves los clientes que tenés para cobrar (${clients.length}).`
            : `Ves solo los clientes asignados a vos (${clients.length}). Los que cargues quedan a tu nombre; si atendés a un cliente que no aparece, pedile al administrador que te lo asigne.`}
        </p>
      )}
      <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Search size={14} color="#666" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
          <input className="input-field" style={{ paddingLeft: 32 }} placeholder="Buscar por nombre, dirección, ciudad, teléfono o DNI..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {isAdmin && (
          <select className="input-field" style={{ width: 'auto', flex: '0 1 230px' }} value={sellerFilter} onChange={(e) => setSellerFilter(e.target.value)} aria-label="Asignado a">
            <option value="todos">Todos ({clients.length})</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.count})</option>)}
            <option value="sin">Sin asignar ({unassigned})</option>
          </select>
        )}
        {zones.length > 0 && (
          <select className="input-field" style={{ width: 'auto', flex: '0 1 190px' }} value={zoneFilter} onChange={(e) => setZoneFilter(e.target.value)} aria-label="Zona">
            <option value="todas">Todas las zonas</option>
            {activeZones.map((z) => <option key={z.id} value={z.id}>{z.name} ({zoneCounts.get(z.id) ?? 0})</option>)}
            <option value="sin">Sin zona ({zoneCounts.get('') ?? 0})</option>
          </select>
        )}
        <select className="input-field" style={{ width: 160 }} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="todos">Todos ({clients.length})</option>
          <option value="cliente">Clientes ({clients.filter((c) => c.type === 'cliente').length})</option>
          <option value="taller">Talleres ({clients.filter((c) => c.type === 'taller').length})</option>
        </select>
        {!readOnly && <button className="btn-primary" onClick={openAdd}><Plus size={14} /> Nuevo</button>}
      </div>
      {incompleteCount > 0 && (
        <button
          type="button"
          onClick={() => setOnlyIncomplete(!onlyIncomplete)}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 14, padding: '6px 12px', borderRadius: 999, cursor: 'pointer', fontSize: 13,
            border: `1px solid ${onlyIncomplete ? '#f59e0b' : '#444'}`, background: onlyIncomplete ? '#f59e0b' : 'transparent', color: onlyIncomplete ? '#111' : '#f59e0b', fontWeight: 600,
          }}
        >
          <AlertTriangle size={14} />
          {onlyIncomplete ? `Mostrando solo los que les faltan datos (${incompleteCount}) — ver todos` : `${incompleteCount} clientes con datos incompletos — ver cuáles`}
        </button>
      )}

      {isAdmin && !readOnly && listFiltered && filtered.length > 0 && (
        <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: 12, marginBottom: 14 }}>
          <Users size={16} color="#FE4806" />
          <span style={{ fontSize: 13, color: '#bbb' }}>A los {filtered.length} clientes de esta lista ponerles</span>
          <select className="input-field" style={{ width: 'auto' }} value={bulkField} onChange={(e) => { setBulkField(e.target.value as BulkField); setBulkTo(null); }}>
            <option value="seller">vendedor / repartidor</option>
            <option value="collector">cobrador</option>
            <option value="zone">zona</option>
          </select>
          <select className="input-field" style={{ width: 'auto', minWidth: 200 }} value={bulkTo ?? 'x'} onChange={(e) => setBulkTo(e.target.value === 'x' ? null : e.target.value)}>
            <option value="x">Elegir…</option>
            {bulkOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            <option value="">{BULK_NONE[bulkField]}</option>
          </select>
          <button className="btn-primary" style={{ padding: '7px 14px' }} disabled={bulkTo === null} onClick={bulkAssign}>Aplicar</button>
        </div>
      )}
      {notice && <div style={{ color: '#4ade80', fontSize: 13, marginBottom: 12 }}>{notice}</div>}

      {showForm && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label>Nombre *</label>
              <input className="input-field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label>Domicilio</label>
              <input className="input-field" placeholder="Calle y número" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </div>
            <div>
              <label>Ciudad</label>
              <input className="input-field" placeholder="Ej.: San Rafael" maxLength={80} value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </div>
            <div>
              <label>Teléfono</label>
              <input className="input-field" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </div>
            <div>
              <label>DNI / CUIT</label>
              <input className="input-field" inputMode="numeric" maxLength={20} value={form.dni} onChange={(e) => setForm({ ...form, dni: e.target.value })} />
            </div>
            {editing && missingData(form).length > 0 && (
              <div style={{ gridColumn: '1 / -1', color: '#f59e0b', fontSize: 12 }}>
                A este cliente le faltan: {missingData(form).join(', ')}. Si los tenés, completalos (se puede guardar igual).
              </div>
            )}
            <div>
              <label>Tipo</label>
              <select className="input-field" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as FieldClientType })}>
                <option value="cliente">Cliente</option>
                <option value="taller">Taller</option>
              </select>
            </div>
            <div>
              <label>Zona de venta</label>
              <select className="input-field" value={form.zoneId} onChange={(e) => setForm({ ...form, zoneId: e.target.value })}>
                <option value="">{isAdmin || editing ? 'Sin zona' : 'La mía (automática)'}</option>
                {activeZones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                {editing?.zoneId && !activeZones.some((z) => z.id === editing.zoneId) && (
                  <option value={editing.zoneId}>{editing.zoneName ?? editing.zoneId}</option>
                )}
              </select>
            </div>
            {isAdmin && (
              <div>
                <label>Asignado a (repartidor o vendedor)</label>
                <select className="input-field" value={form.sellerId} onChange={(e) => setForm({ ...form, sellerId: e.target.value })}>
                  <option value="">Sin asignar (solo lo ve el administrador)</option>
                  {assignable.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.role === 'vendedor' ? 'vendedor' : 'repartidor'})</option>)}
                  {editing?.sellerId && !assignable.some((s) => s.id === editing.sellerId) && (
                    <option value={editing.sellerId}>{editing.sellerName ?? editing.sellerId} (desactivado)</option>
                  )}
                </select>
              </div>
            )}
            {isAdmin && (
              <div>
                <label>Cobrador</label>
                <select className="input-field" value={form.collectorId} onChange={(e) => setForm({ ...form, collectorId: e.target.value })}>
                  <option value="">Sin cobrador</option>
                  {collectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  {editing?.collectorId && !collectors.some((s) => s.id === editing.collectorId) && (
                    <option value={editing.collectorId}>{editing.collectorName ?? editing.collectorId} (desactivado)</option>
                  )}
                </select>
              </div>
            )}
            <div style={{ gridColumn: '1 / -1' }}>
              <label>Notas / pedido habitual</label>
              <input className="input-field" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>
          </div>
          {error && <div style={{ color: '#f87171', fontSize: 13, marginTop: 10 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
            <button className="btn-secondary" onClick={() => setShowForm(false)}>Cancelar</button>
            <button className="btn-primary" onClick={save}>{editing ? 'Guardar cambios' : 'Crear'}</button>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>{isAdmin || clients.length > 0 ? 'No hay clientes que coincidan.' : 'Todavía no tenés clientes asignados.'}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visible.map((c) => (
            <div key={c.id} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                {c.type === 'taller' ? <Building2 size={16} color="#FE4806" /> : <User size={16} color="#60a5fa" />}
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: '#fff', fontWeight: 600, fontSize: 14 }}>{c.name}</div>
                  <div style={{ color: '#888', fontSize: 12 }}>{c.address}{c.city ? `, ${c.city}` : ''}{c.phone ? ` · ${c.phone}` : ''}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', fontSize: 12, marginTop: 2 }}>
                    {c.dni && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#bbb' }}><IdCard size={12} /> {c.dni}</span>}
                    {missingData(c).length > 0 && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#f59e0b' }}>
                        <AlertTriangle size={12} /> Falta: {missingData(c).join(', ')}
                      </span>
                    )}
                    {c.zoneName && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#a78bfa' }}><MapPin size={12} /> {c.zoneName}</span>}
                    {isAdmin && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: c.sellerId ? '#FE4806' : '#777' }}>
                        <UserRound size={12} /> {c.sellerId ? `Asignado a ${c.sellerName ?? c.sellerId}` : 'Sin asignar'}
                      </span>
                    )}
                    {isAdmin && c.collectorId && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#4ade80' }}><Wallet size={12} /> Cobra {c.collectorName ?? c.collectorId}</span>
                    )}
                  </div>
                  {c.notes && <div style={{ color: '#666', fontSize: 12, marginTop: 2 }}>{c.notes}</div>}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                {accounts.has(c.id) && (() => {
                  const balance = accounts.get(c.id)!.balance;
                  const color = balance > 0.5 ? '#f87171' : balance < -0.5 ? '#4ade80' : '#666';
                  const body = (
                    <>
                      <div style={{ fontWeight: 700, fontSize: 13, color }}>{fmt(balance)}</div>
                      <div style={{ fontSize: 10, color: '#666' }}>{balance > 0.5 ? 'debe' : balance < -0.5 ? 'a favor' : 'al día'}</div>
                    </>
                  );
                  // Tocando el saldo se abre la cuenta corriente completa (compras, cuotas y cobros).
                  return me ? (
                    <button
                      className="btn-secondary"
                      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', textAlign: 'right' }}
                      title="Ver cuenta corriente"
                      onClick={() => setOpenAccount(accounts.get(c.id)!)}
                    >
                      <BookOpen size={15} color="#FE4806" />
                      <div>{body}<div style={{ fontSize: 10, color: '#FE4806' }}>ver cuenta</div></div>
                    </button>
                  ) : (
                    <div style={{ textAlign: 'right' }}>{body}</div>
                  );
                })()}
                {!readOnly && (
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button className="btn-secondary" style={{ padding: '4px 8px' }} onClick={() => openEdit(c)}><Edit2 size={13} /></button>
                    {canDelete && (
                      <button className="btn-danger" style={{ padding: '4px 8px' }} onClick={() => remove(c)}><Trash2 size={13} /></button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {filtered.length > visible.length && (
            <button className="btn-secondary" style={{ justifyContent: 'center' }} onClick={() => setPage({ key: filterKey, size: limit + PAGE })}>
              Mostrar más ({visible.length} de {filtered.length})
            </button>
          )}
        </div>
      )}

      {openAccount && me && (
        <AccountDetail
          key={openAccount.id}
          token={token}
          account={openAccount}
          me={me}
          onClose={() => setOpenAccount(null)}
          onChanged={(patch) => {
            if (patch) {
              setOpenAccount((cur) => (cur ? { ...cur, ...patch } : cur));
              refresh();
            }
            reloadAccounts();
          }}
        />
      )}
    </div>
  );
}
