import { useEffect, useState } from 'react';
import { Check, Edit2, MapPin, Plus, X } from 'lucide-react';
import { createZone, fetchZones, updateZone } from '../api';
import type { Zone } from '../types';

interface Props {
  token: string;
}

// Zonas de venta (San Rafael, Alvear, Malargüe…). Se le ponen a cada cliente y a cada vendedor/transporte
// desde Clientes y Equipo; acá solo se crean, se renombran y se desactivan.
export default function ZonasPanel({ token }: Props) {
  const [zones, setZones] = useState<Zone[]>([]);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [error, setError] = useState('');

  function load() {
    fetchZones(token)
      .then((r) => setZones(r.zones.slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'es'))))
      .catch((e) => setError(e instanceof Error ? e.message : 'No se pudieron cargar las zonas.'));
  }
  useEffect(load, [token]);

  async function add() {
    if (!name.trim()) return;
    setError('');
    try {
      await createZone(token, name.trim());
      setName('');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear.');
    }
  }

  async function rename(z: Zone) {
    if (!editName.trim()) return;
    try {
      await updateZone(token, z.id, { name: editName.trim() });
      setEditing(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    }
  }

  async function toggle(z: Zone) {
    if (z.active && !confirm(`¿Desactivar la zona ${z.name}? Los clientes que la tienen la conservan, pero no se va a poder elegir para nuevos.`)) return;
    try {
      await updateZone(token, z.id, { active: !z.active });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    }
  }

  return (
    <div style={{ maxWidth: 640 }}>
      <p style={{ color: '#888', fontSize: 13, margin: '0 0 14px' }}>
        Creá las zonas donde venden (por ejemplo San Rafael, General Alvear, Malargüe). Después, en <b>Clientes</b> le ponés la zona a cada cliente
        (también de a muchos juntos) y en <b>Equipo</b> elegís qué zonas atiende cada vendedor y el transporte.
      </p>
      <div className="card" style={{ display: 'flex', gap: 8, padding: 12, marginBottom: 16 }}>
        <input className="input-field" placeholder="Nombre de la zona nueva" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn-primary" disabled={!name.trim()} onClick={add}><Plus size={14} /> Agregar</button>
      </div>
      {error && <div style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{error}</div>}
      {zones.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>Todavía no hay zonas.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {zones.map((z) => (
            <div key={z.id} className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 12, opacity: z.active ? 1 : 0.55, borderLeft: `4px solid ${z.active ? '#a78bfa' : '#444'}` }}>
              <MapPin size={16} color="#a78bfa" />
              {editing === z.id ? (
                <>
                  <input className="input-field" autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void rename(z); if (e.key === 'Escape') setEditing(null); }} />
                  <button className="btn-primary" style={{ padding: '5px 9px' }} onClick={() => rename(z)}><Check size={14} /></button>
                  <button className="btn-secondary" style={{ padding: '5px 9px' }} onClick={() => setEditing(null)}><X size={14} /></button>
                </>
              ) : (
                <>
                  <div style={{ flex: 1 }}>
                    <div style={{ color: '#fff', fontWeight: 600 }}>{z.name}</div>
                    <div style={{ color: '#888', fontSize: 12 }}>{z.clients} cliente{z.clients !== 1 ? 's' : ''}{z.active ? '' : ' · desactivada'}</div>
                  </div>
                  <button className="btn-secondary" style={{ padding: '5px 9px' }} onClick={() => { setEditing(z.id); setEditName(z.name); }}><Edit2 size={13} /></button>
                  <button className="btn-secondary" style={{ padding: '5px 12px', fontSize: 12 }} onClick={() => toggle(z)}>{z.active ? 'Desactivar' : 'Activar'}</button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
