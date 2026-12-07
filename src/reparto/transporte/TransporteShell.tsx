import { useState } from 'react';
import { CheckCircle2, Truck } from 'lucide-react';
import AppSidebar from '../../components/AppSidebar';
import type { SidebarSection } from '../../components/AppSidebar';
import EntregasPanel from '../admin/EntregasPanel';
import type { Session } from '../types';

interface Props {
  session: Session;
  onLogout: () => void;
}

// El transporte ve las ventas que hay que llevar (con dirección, teléfono, zona y días de atraso),
// imprime la guía del día y las marca entregadas.
type Section = 'entregas' | 'entregadas';

const sections: SidebarSection[] = [
  {
    label: 'Transporte',
    links: [
      { id: 'entregas', label: 'Para entregar', icon: Truck },
      { id: 'entregadas', label: 'Entregadas', icon: CheckCircle2 },
    ],
  },
];

export default function TransporteShell({ session, onLogout }: Props) {
  const [section, setSection] = useState<Section>('entregas');
  return (
    <div className="app-shell">
      <AppSidebar
        brand="EL MANÁ"
        tagline="Panel de Transporte"
        sections={sections}
        activeId={section}
        onNavigate={(id) => setSection(id as Section)}
        userLabel={session.staff.name}
        onLogout={onLogout}
      />
      <main className="app-main">
        <div style={{ padding: '28px 32px', maxWidth: 1000 }}>
          <h1 style={{ fontSize: 26, fontWeight: 700, color: '#fff', marginBottom: 20 }}>{section === 'entregas' ? 'Ventas para entregar' : 'Entregadas'}</h1>
          {section === 'entregas' && <EntregasPanel key="a" token={session.token} initialTab="a_entregar" hideTabs />}
          {section === 'entregadas' && <EntregasPanel key="e" token={session.token} initialTab="entregada" hideTabs />}
        </div>
      </main>
    </div>
  );
}
