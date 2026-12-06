import { useEffect, useMemo, useState } from 'react';
import { Plus, Search, Edit2, Trash2, Building2, User, UserRound, Users } from 'lucide-react';
import { assignClients, createClient, deleteClient, fetchClientAccounts, fetchClients, fetchStaffList, subscribeClients, updateClient } from '../api';
import type { ClientAccount, FieldClient, FieldClientType, Staff } from '../types';

interface Props {
  token: string;
  canDelete: boolean;
  /**
   * Usuario actual cuando es repartidor/vendedor: el servidor le manda solo sus clientes y los que
   * crea quedan asignados a él. Sin esto (admin) se ven todos y se asignan.
   */
  mineId?: string;
}

const PAGE = 100;

type Filter = 'todos' | FieldClientType;

const emptyForm = () => ({ name: '', address: '', phone: '', notes: '', type: 'cliente' as FieldClientType, sellerId: '' });
const fmt = (n: number) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n);

export default function ClientesPanel({ token, canDelete, mineId }: Props) {
  const isAdmin = !mineId;
  const [clients, setClients] = useState<FieldClient[]>([]);
  const [balances, setBalances] = useState<Map<string, number>>(new Map());
  const [staff, setStaff] = useState<Staff[]>([]);
  // Admin: 'todos', 'sin' (sin asignar) o el id de un repartidor/vendedor.
  const [sellerFilter, setSellerFilter] = useState<string>('todos');
  const [filter, setFilter] = useState<Filter>('todos');
  const [search, setSearch] = useState('');
  const filterKey = `${search}|${filter}|${sellerFilter}`;
  const [page, setPage] = useState({ key: filterKey, size: PAGE });
  const limit = page.key === filterKey ? page.size : PAGE;
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<FieldClient | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [error, setError] = useState('');
  const [bulkTo, setBulkTo] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => subscribeClients(token, setClients), [token]);
  useEffect(() => {
    if (isAdmin) fetchStaffList(token).then(setStaff).catch(() => {});
  }, [token, isAdmin]);

  useEffect(() => {
    let cancelled = false;
    fetchClientAccounts(token)
      .then((accounts: ClientAccount[]) => {
        if (!cancelled) setBalances(new Map(accounts.map((a) => [a.id, a.balance])));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, clients.length]);

  function refresh() {
    fetchClients(token).then(setClients).catch(() => {});
  }

  // A quién se pueden asignar: repartidores y vendedores activos.
  const assignable = useMemo(
    () => staff.filter((s) => s.role === 'repartidor' || s.role === 'vendedor').sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [staff]
  );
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients
      .filter((c) => filter === 'todos' || c.type === filter)
      .filter((c) => !isAdmin || sellerFilter === 'todos' || (sellerFilter === 'sin' ? !c.sellerId : c.sellerId === sellerFilter))
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.address.toLowerCase().includes(q) || (c.phone ?? '').includes(q) || (c.notes ?? '').toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [clients, filter, search, sellerFilter, isAdmin]);

  const visible = filtered.slice(0, limit);
  const listFiltered = isAdmin && (sellerFilter !== 'todos' || search.trim() !== '' || filter !== 'todos');

  function openAdd() {
    setEditing(null);
    setForm({ ...emptyForm(), sellerId: isAdmin && sellerFilter !== 'todos' && sellerFilter !== 'sin' ? sellerFilter : '' });
    setShowForm(true);
    setError('');
  }

  function openEdit(c: FieldClient) {
    setEditing(c);
    setForm({ name: c.name, address: c.address, phone: c.phone ?? '', notes: c.notes ?? '', type: c.type, sellerId: c.sellerId ?? '' });
    setShowForm(true);
    setError('');
  }

  async function save() {
    if (!form.name.trim() || !form.address.trim()) {
      setError('Nombre y dirección son obligatorios.');
      return;
    }
    const { sellerId, ...data } = form;
    // Solo el admin asigna; a un vendedor el servidor le asigna siempre sus propios clientes.
    const assignment = isAdmin ? { sellerId: sellerId || null } : {};
    try {
      if (editing) {
        await updateClient(token, editing.id, { ...data, ...assignment });
      } else {
        const id = `cl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        await createClient(token, { id, ...data, ...assignment });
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

  async function bulkAssign() {
    if (bulkTo === null) return;
    const target = bulkTo === '' ? 'nadie (sin asignar)' : assignable.find((s) => s.id === bulkTo)?.name ?? bulkTo;
    if (!confirm(`¿Asignar los ${filtered.length} clientes de esta lista a ${target}?`)) return;
    try {
      const r = await assignClients(token, filtered.map((c) => c.id), bulkTo || null);
      setNotice(`Listo: ${r.updated} clientes asignados a ${target}.`);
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
          Ves solo los clientes asignados a vos ({clients.length}). Los que cargues quedan a tu nombre; si atendés a un cliente que no aparece, pedile al administrador que te lo asigne.
        </p>
      )}
      <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Search size={14} color="#666" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }} />
          <input className="input-field" style={{ paddingLeft: 32 }} placeholder="Buscar por nombre, dirección, teléfono o DNI..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {isAdmin && (
          <select className="input-field" style={{ width: 'auto', flex: '0 1 230px' }} value={sellerFilter} onChange={(e) => setSellerFilter(e.target.value)} aria-label="Asignado a">
            <option value="todos">Todos ({clients.length})</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.count})</option>)}
            <option value="sin">Sin asignar ({unassigned})</option>
          </select>
        )}
        <select className="input-field" style={{ width: 160 }} value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="todos">Todos ({clients.length})</option>
          <option value="cliente">Clientes ({clients.filter((c) => c.type === 'cliente').length})</option>
          <option value="taller">Talleres ({clients.filter((c) => c.type === 'taller').length})</option>
        </select>
        <button className="btn-primary" onClick={openAdd}><Plus size={14} /> Nuevo</button>
      </div>

      {isAdmin && listFiltered && filtered.length > 0 && (
        <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: 12, marginBottom: 14 }}>
          <Users size={16} color="#FE4806" />
          <span style={{ fontSize: 13, color: '#bbb', flex: '1 1 220px' }}>Asignar los {filtered.length} clientes de esta lista a:</span>
          <select className="input-field" style={{ width: 'auto', minWidth: 200 }} value={bulkTo ?? 'x'} onChange={(e) => setBulkTo(e.target.value === 'x' ? null : e.target.value)}>
            <option value="x">Elegir…</option>
            {assignable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            <option value="">Nadie (sin asignar)</option>
          </select>
          <button className="btn-primary" style={{ padding: '7px 14px' }} disabled={bulkTo === null} onClick={bulkAssign}>Asignar</button>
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
            <div style={{ gridColumn: '1 / -1' }}>
              <label>Dirección *</label>
              <input className="input-field" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </div>
            <div>
              <label>Teléfono</label>
              <input className="input-field" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </div>
            <div>
              <label>Tipo</label>
              <select className="input-field" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as FieldClientType })}>
                <option value="cliente">Cliente</option>
                <option value="taller">Taller</option>
              </select>
            </div>
            {isAdmin && (
              <div style={{ gridColumn: '1 / -1' }}>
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
                  <div style={{ color: '#888', fontSize: 12 }}>{c.address}{c.phone ? ` · ${c.phone}` : ''}</div>
                  {isAdmin && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, marginTop: 2, color: c.sellerId ? '#FE4806' : '#777' }}>
                      <UserRound size={12} /> {c.sellerId ? `Asignado a ${c.sellerName ?? c.sellerId}` : 'Sin asignar'}
                    </div>
                  )}
                  {c.notes && <div style={{ color: '#666', fontSize: 12, marginTop: 2 }}>{c.notes}</div>}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                {balances.has(c.id) && (
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontWeight: 700, fontSize: 13, color: balances.get(c.id)! > 0 ? '#f87171' : balances.get(c.id)! < 0 ? '#4ade80' : '#666' }}>
                      {fmt(balances.get(c.id)!)}
                    </div>
                    <div style={{ fontSize: 10, color: '#666' }}>{balances.get(c.id)! > 0 ? 'debe' : balances.get(c.id)! < 0 ? 'a favor' : 'al día'}</div>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 4 }}>
                  <button className="btn-secondary" style={{ padding: '4px 8px' }} onClick={() => openEdit(c)}><Edit2 size={13} /></button>
                  {canDelete && (
                    <button className="btn-danger" style={{ padding: '4px 8px' }} onClick={() => remove(c)}><Trash2 size={13} /></button>
                  )}
                </div>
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
    </div>
  );
}
