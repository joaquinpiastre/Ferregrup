import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Banknote, Home as HomeIcon, UserCheck, Wallet } from 'lucide-react';
import AppSidebar from '../../components/AppSidebar';
import type { SidebarSection } from '../../components/AppSidebar';
import { subscribeGoals } from '../api';
import GoalProgressBar from '../shared/GoalProgressBar';
import ClientesPanel from '../shared/ClientesPanel';
import CuentasPanel from '../admin/CuentasPanel';
import AtrasadosPanel from '../admin/AtrasadosPanel';
import CobrosForm from '../repartidor/CobrosForm';
import type { CourierWeeklyGoals, Session } from '../types';

interface Props {
  session: Session;
  onLogout: () => void;
}

// El cobrador ve las cuentas corrientes y los atrasados de los clientes que tiene asignados,
// registra cobros y sigue su objetivo semanal. No vende ni toca stock.
type Section = 'home' | 'cobros' | 'cuentas' | 'atrasados' | 'clientes';

const TITLES: Record<Section, string> = {
  home: 'Inicio',
  cobros: 'Registrar un cobro',
  cuentas: 'Cuentas corrientes',
  atrasados: 'Atrasados',
  clientes: 'Mis clientes',
};

const sections: SidebarSection[] = [
  { links: [{ id: 'home', label: 'Inicio', icon: HomeIcon }] },
  {
    label: 'Cobranza',
    links: [
      { id: 'cobros', label: 'Registrar cobro', icon: Wallet },
      { id: 'cuentas', label: 'Cuentas corrientes', icon: Banknote },
      { id: 'atrasados', label: 'Atrasados', icon: AlertTriangle },
      { id: 'clientes', label: 'Mis clientes', icon: UserCheck },
    ],
  },
];

function Inicio({ session, onNavigate }: { session: Session; onNavigate: (s: Section) => void }) {
  const [goals, setGoals] = useState<CourierWeeklyGoals[]>([]);
  useEffect(() => subscribeGoals(session.token, setGoals), [session.token]);
  const currentGoal = useMemo(() => goals[0]?.weeks.find((w) => w.state === 'actual'), [goals]);
  const shortcuts: { id: Section; label: string; icon: typeof Wallet }[] = [
    { id: 'cobros', label: 'Registrar un cobro', icon: Wallet },
    { id: 'atrasados', label: 'Ver atrasados', icon: AlertTriangle },
    { id: 'cuentas', label: 'Cuentas corrientes', icon: Banknote },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <h1 style={{ fontSize: 26, fontWeight: 700, color: '#fff' }}>Hola, {session.staff.name}</h1>
      {currentGoal ? (
        <div style={{ maxWidth: 420 }}>
          <div style={{ color: '#888', fontSize: 13, marginBottom: 6 }}>Tu objetivo de cobranza de esta semana</div>
          <GoalProgressBar goal={currentGoal} />
        </div>
      ) : (
        <p style={{ color: '#888', fontSize: 13 }}>Cuando tengas clientes asignados con cuotas, acá vas a ver tu objetivo de cobranza de la semana.</p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10, maxWidth: 640 }}>
        {shortcuts.map(({ id, label, icon: Icon }) => (
          <button key={id} className="btn-secondary" style={{ justifyContent: 'flex-start', padding: '14px 16px' }} onClick={() => onNavigate(id)}>
            <Icon size={16} color="#FE4806" /> {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function CobradorShell({ session, onLogout }: Props) {
  const [section, setSection] = useState<Section>('home');
  return (
    <div className="app-shell">
      <AppSidebar
        brand="EL MANÁ"
        tagline="Panel de Cobrador"
        sections={sections}
        activeId={section}
        onNavigate={(id) => setSection(id as Section)}
        userLabel={session.staff.name}
        onLogout={onLogout}
      />
      <main className="app-main">
        <div style={{ padding: '28px 32px', maxWidth: 1000 }}>
          {section !== 'home' && <h1 style={{ fontSize: 26, fontWeight: 700, color: '#fff', marginBottom: 20 }}>{TITLES[section]}</h1>}
          {section === 'home' && <Inicio session={session} onNavigate={setSection} />}
          {section === 'cobros' && <CobrosForm session={session} />}
          {section === 'cuentas' && <CuentasPanel token={session.token} mineId={session.staff.id} />}
          {section === 'atrasados' && <AtrasadosPanel token={session.token} />}
          {section === 'clientes' && <ClientesPanel token={session.token} canDelete={false} mineId={session.staff.id} readOnly />}
        </div>
      </main>
    </div>
  );
}
