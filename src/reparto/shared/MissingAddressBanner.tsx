import { useState } from 'react';
import { MapPinOff } from 'lucide-react';
import { updateClient } from '../api';

/** ¿Al cliente le falta la dirección? (vacía o "Sin domicilio", como quedaron las planillas sin dato). */
function lacksAddress(c: { address?: string | null }): boolean {
  const a = (c.address ?? '').trim().toLowerCase();
  return !a || a === 'sin domicilio';
}

interface Props {
  token: string;
  client: { id: string; name: string; address?: string | null; city?: string | null };
  /** Puede cargarla acá mismo (admin, y vendedor/repartidor con sus clientes). Si no, solo avisa. */
  canEdit: boolean;
  /** Después de guardar: para que la pantalla muestre la dirección nueva. */
  onSaved?: (address: string, city: string | null) => void;
}

/** Cartel bien visible cuando el cliente no tiene la dirección cargada, con lo necesario para cargarla. */
export default function MissingAddressBanner({ token, client, canEdit, onSaved }: Props) {
  const [address, setAddress] = useState('');
  const [city, setCity] = useState(client.city ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  if (!lacksAddress(client)) return null;

  async function save() {
    const a = address.trim();
    const c = city.trim();
    // Se guarda lo que haya: la calle sola, la ciudad sola o las dos.
    if (!a && !c) {
      setError('Escribí la calle y el número, o al menos la ciudad.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await updateClient(token, client.id, { ...(a ? { address: a } : {}), ...(c ? { city: c } : {}) });
      onSaved?.(a || (client.address ?? ''), c || null);
      if (!a) setNotice('Ciudad guardada. Cuando tengas la calle y el número, cargalos acá.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la dirección.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div role="alert" style={{ background: '#3a2a05', border: '2px solid #f59e0b', borderRadius: 12, padding: '12px 14px', margin: '10px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fbbf24', fontWeight: 800, fontSize: 15 }}>
        <MapPinOff size={18} /> {client.name} no tiene la dirección cargada
      </div>
      <div style={{ color: '#fde68a', fontSize: 13, marginTop: 4 }}>
        {canEdit
          ? 'Cargala ahora: sin dirección, Transporte no sabe adónde llevar la mercadería ni el cobrador adónde ir.'
          : 'Avisale al vendedor o al administrador para que la carguen.'}
      </div>
      {canEdit && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <input className="input-field" style={{ flex: '2 1 200px' }} placeholder="Calle y número" value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Dirección" />
          <input className="input-field" style={{ flex: '1 1 140px' }} placeholder="Ciudad" value={city} onChange={(e) => setCity(e.target.value)} aria-label="Ciudad" />
          <button type="button" className="btn-primary" style={{ background: '#f59e0b', color: '#111' }} disabled={saving} onClick={() => void save()}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      )}
      {error && <div style={{ color: '#fca5a5', fontSize: 13, marginTop: 6 }}>{error}</div>}
      {notice && !error && <div style={{ color: '#86efac', fontSize: 13, marginTop: 6 }}>{notice}</div>}
    </div>
  );
}
