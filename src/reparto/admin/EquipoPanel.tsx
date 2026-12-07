import { useEffect, useState } from 'react';
import { Plus, Truck, Store, Edit2, ShoppingBag, Wallet, PackageCheck, Percent } from 'lucide-react';
import { createTeamMember, fetchAppSettings, fetchTeam, fetchZones, saveAppSettings, setStaffZones, updateTeamMember } from '../api';
import { ROLE_LABEL, type StaffRole, type TeamMember, type Zone } from '../types';

interface Props {
  token: string;
  currentUserId: string;
}

const ROLE_ICON: Record<StaffRole, typeof Truck> = {
  admin: Store,
  repartidor: Truck,
  vendedor: ShoppingBag,
  cobrador: Wallet,
  transporte: PackageCheck,
};

const ROLE_COLOR: Record<StaffRole, string> = {
  admin: '#60a5fa',
  repartidor: '#FE4806',
  vendedor: '#4ade80',
  cobrador: '#facc15',
  transporte: '#a78bfa',
};

const ROLE_HELP: Record<StaffRole, string> = {
  admin: 'Ve y maneja todo el sistema.',
  repartidor: 'Vende, cobra y reparte a sus clientes; tiene camioneta, ruta y pedidos en calle.',
  vendedor: 'Vende y cobra a sus clientes, arma presupuestos y tiene su camioneta.',
  cobrador: 'Ve las cuentas corrientes, atrasados y su objetivo de los clientes que tiene para cobrar, y cobra.',
  transporte: 'Ve las ventas a entregar (con dirección, teléfono y días de atraso) y las marca entregadas.',
};

const emptyForm = () => ({ id: '', name: '', pin: '', role: 'repartidor' as StaffRole, wholesale: false, zoneIds: [] as string[] });

export default function EquipoPanel({ token, currentUserId }: Props) {
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [error, setError] = useState('');
  const [discount, setDiscount] = useState<number | null>(null);
  const [discountInput, setDiscountInput] = useState<string | null>(null);

  const availableRoles: StaffRole[] = ['repartidor', 'vendedor', 'cobrador', 'transporte', 'admin'];

  function refresh() {
    fetchTeam(token).then(setTeam).catch(() => {});
    fetchZones(token).then((r) => setZones(r.zones.filter((z) => z.active))).catch(() => {});
  }

  useEffect(refresh, [token]);
  useEffect(() => {
    fetchAppSettings(token).then((s) => setDiscount(s.wholesaleDiscount)).catch(() => {});
  }, [token]);

  function openAdd() {
    setEditing(null);
    setForm(emptyForm());
    setShowForm(true);
    setError('');
  }

  function openEdit(m: TeamMember) {
    setEditing(m);
    setForm({ id: m.id, name: m.name, pin: '', role: m.role, wholesale: m.wholesale, zoneIds: m.zoneIds ?? [] });
    setShowForm(true);
    setError('');
  }

  async function save() {
    try {
      if (editing) {
        await updateTeamMember(token, editing.id, { name: form.name, pin: form.pin || undefined, role: form.role, wholesale: form.wholesale });
        await setStaffZones(token, editing.id, form.zoneIds);
      } else {
        if (!form.id.trim() || !form.name.trim() || !/^\d{4}$/.test(form.pin)) {
          setError('Completá usuario, nombre y un PIN de 4 dígitos.');
          return;
        }
        await createTeamMember(token, { id: form.id.trim(), name: form.name.trim(), pin: form.pin, role: form.role, wholesale: form.wholesale });
        if (form.zoneIds.length) await setStaffZones(token, form.id.trim(), form.zoneIds);
      }
      setShowForm(false);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    }
  }

  async function toggleActive(m: TeamMember) {
    await updateTeamMember(token, m.id, { active: !m.active });
    refresh();
  }

  async function saveDiscount() {
    const n = Number((discountInput ?? '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 80) {
      setError('El descuento mayorista va de 0 a 80%.');
      return;
    }
    try {
      await saveAppSettings(token, { wholesaleDiscount: n });
      setDiscount(n);
      setDiscountInput(null);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    }
  }

  const sells = form.role === 'repartidor' || form.role === 'vendedor';
  const zoneName = (id: string) => zones.find((z) => z.id === id)?.name ?? '';

  return (
    <div>
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: 14, marginBottom: 14 }}>
        <Percent size={16} color="#FE4806" />
        <span style={{ fontSize: 13, color: '#bbb', flex: '1 1 260px' }}>
          Precio mayorista (para quienes tienen tildado "vende a precio mayorista"): precio de venta menos
        </span>
        {discountInput === null ? (
          <>
            <b style={{ color: '#fff', fontSize: 15 }}>{discount ?? '…'}%</b>
            <button className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setDiscountInput(String(discount ?? 0))}>Cambiar</button>
          </>
        ) : (
          <>
            <input className="input-field" style={{ width: 80 }} inputMode="decimal" value={discountInput} onChange={(e) => setDiscountInput(e.target.value)} />
            <span style={{ color: '#888' }}>%</span>
            <button className="btn-primary" style={{ padding: '5px 12px', fontSize: 12 }} onClick={saveDiscount}>Guardar</button>
            <button className="btn-secondary" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setDiscountInput(null)}>Cancelar</button>
          </>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 14 }}>
        <button className="btn-primary" onClick={openAdd}><Plus size={14} /> Nuevo usuario</button>
      </div>

      {showForm && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            {!editing && (
              <div>
                <label>Usuario (para el login)</label>
                <input className="input-field" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} placeholder="ej: juan" />
              </div>
            )}
            <div>
              <label>Nombre</label>
              <input className="input-field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div>
              <label>PIN {editing ? '(dejar vacío para no cambiarlo)' : ''}</label>
              <input className="input-field" inputMode="numeric" maxLength={4} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
            </div>
            <div>
              <label>Rol</label>
              <select
                className="input-field"
                value={form.role}
                onChange={(e) => {
                  const role = e.target.value as StaffRole;
                  setForm({ ...form, role, wholesale: editing ? form.wholesale : role === 'vendedor' });
                }}
                disabled={!!editing && editing.id === currentUserId}
              >
                {availableRoles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              <div style={{ color: '#777', fontSize: 12, marginTop: 4 }}>{ROLE_HELP[form.role]}</div>
            </div>
            {sells && (
              <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="checkbox" id="wholesale" checked={form.wholesale} onChange={(e) => setForm({ ...form, wholesale: e.target.checked })} style={{ width: 16, height: 16 }} />
                <label htmlFor="wholesale" style={{ margin: 0, cursor: 'pointer' }}>
                  Vende a precio mayorista ({discount ?? 0}% menos que el precio de venta)
                </label>
              </div>
            )}
            {form.role !== 'admin' && (
              <div style={{ gridColumn: '1 / -1' }}>
                <label>Zonas {form.role === 'transporte' ? '(ve solo las entregas de estas zonas; sin zonas ve todas)' : 'de venta'}</label>
                {zones.length === 0 ? (
                  <div style={{ color: '#777', fontSize: 12 }}>Todavía no hay zonas. Crealas en Directorio → Zonas.</div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {zones.map((z) => {
                      const on = form.zoneIds.includes(z.id);
                      return (
                        <button
                          key={z.id}
                          type="button"
                          className={on ? 'btn-primary' : 'btn-secondary'}
                          style={{ padding: '5px 10px', fontSize: 12 }}
                          onClick={() => setForm({ ...form, zoneIds: on ? form.zoneIds.filter((x) => x !== z.id) : [...form.zoneIds, z.id] })}
                        >
                          {z.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
          {error && <div style={{ color: '#f87171', fontSize: 13, marginTop: 10 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
            <button className="btn-secondary" onClick={() => setShowForm(false)}>Cancelar</button>
            <button className="btn-primary" onClick={save}>{editing ? 'Guardar cambios' : 'Crear'}</button>
          </div>
        </div>
      )}
      {!showForm && error && <div style={{ color: '#f87171', fontSize: 13, marginBottom: 10 }}>{error}</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {team.map((m) => {
          const Icon = ROLE_ICON[m.role] ?? Store;
          const zoneNames = (m.zoneIds ?? []).map(zoneName).filter(Boolean);
          return (
            <div key={m.id} className="card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 14, opacity: m.active ? 1 : 0.5 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <Icon size={16} color={ROLE_COLOR[m.role] ?? '#999'} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: '#fff', fontWeight: 600, fontSize: 14 }}>{m.name}</div>
                  <div style={{ color: '#888', fontSize: 12 }}>
                    @{m.id} · {ROLE_LABEL[m.role] ?? m.role}
                    {m.wholesale ? ' · precio mayorista' : ''}
                    {zoneNames.length ? ` · ${zoneNames.join(', ')}` : ''}
                    {!m.active ? ' · Inactivo' : ''}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn-secondary" style={{ padding: '4px 8px' }} onClick={() => openEdit(m)}><Edit2 size={13} /></button>
                {m.id !== currentUserId && (
                  <button className={m.active ? 'btn-danger' : 'btn-primary'} style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => toggleActive(m)}>
                    {m.active ? 'Desactivar' : 'Activar'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
