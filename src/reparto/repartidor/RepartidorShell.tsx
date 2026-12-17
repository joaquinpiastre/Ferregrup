import { useCallback, useEffect, useState } from 'react';
import { arToday } from '../shared/dateFormat';
import { Home as HomeIcon, MapPin, Send, UserCheck, Package, Wallet, Banknote, ShoppingCart, AlertTriangle, Sparkles, Tag, Truck, FileText } from 'lucide-react';
import AppSidebar from '../../components/AppSidebar';
import type { SidebarSection } from '../../components/AppSidebar';
import { endShift, fetchActiveShift, fetchRouteStops, fetchStreetOrders, postGpsUpdate, startShift, subscribeRouteStops, subscribeStreetOrders } from '../api';
import Home from './Home';
import RutaDelDia from './RutaDelDia';
import PedidoCalle from './PedidoCalle';
import ClientesPanel from '../shared/ClientesPanel';
import CatalogoPanel from '../shared/CatalogoPanel';
import CobrosForm from './CobrosForm';
import AtrasadosPanel from '../admin/AtrasadosPanel';
import CuentasPanel from '../admin/CuentasPanel';
import VentasPanel from '../admin/VentasPanel';
import PromosPanel from '../shared/PromosPanel';
import CamionetaPanel from '../admin/CamionetaPanel';
import CotizacionesPanel from '../admin/CotizacionesPanel';
import AsistentePanel from '../shared/AsistentePanel';
import type { RouteStop, Session, Shift, StreetOrder } from '../types';

interface Props {
  session: Session;
  onLogout: () => void;
}

type Section = 'home' | 'asistente' | 'ruta' | 'pedido' | 'ventas' | 'promos' | 'cotizaciones' | 'camioneta' | 'clientes' | 'catalogo' | 'cuentas' | 'cobros' | 'atrasados';

const TITLES: Record<Section, string> = {
  home: 'Inicio',
  asistente: 'Asistente IA',
  ruta: 'Mi ruta',
  pedido: 'Pedido en calle',
  ventas: 'Ventas',
  promos: 'Promos',
  cotizaciones: 'Presupuestos',
  camioneta: 'Mi camioneta',
  clientes: 'Clientes',
  catalogo: 'Catálogo',
  cuentas: 'Cuentas corrientes',
  cobros: 'Cobros',
  atrasados: 'Atrasados',
};

const sections: SidebarSection[] = [
  {
    links: [
      { id: 'home', label: 'Inicio', icon: HomeIcon },
      { id: 'asistente', label: 'Asistente IA', icon: Sparkles },
    ],
  },
  {
    label: 'Reparto',
    links: [
      { id: 'ruta', label: 'Mi ruta', icon: MapPin },
      { id: 'pedido', label: 'Pedido en calle', icon: Send },
      { id: 'camioneta', label: 'Mi camioneta', icon: Truck },
    ],
  },
  {
    label: 'Ventas y cobros',
    links: [
      { id: 'ventas', label: 'Ventas', icon: ShoppingCart },
      { id: 'promos', label: 'Promos', icon: Tag },
      { id: 'cotizaciones', label: 'Presupuestos', icon: FileText },
      { id: 'cobros', label: 'Cobros', icon: Wallet },
      { id: 'cuentas', label: 'Cuentas corrientes', icon: Banknote },
      { id: 'atrasados', label: 'Atrasados', icon: AlertTriangle },
    ],
  },
  {
    label: 'Consultas',
    links: [
      { id: 'clientes', label: 'Clientes', icon: UserCheck },
      { id: 'catalogo', label: 'Catálogo', icon: Package },
    ],
  },
];

function today(): string {
  return arToday();
}

export default function RepartidorShell({ session, onLogout }: Props) {
  const [section, setSection] = useState<Section>('home');
  const [shift, setShift] = useState<Shift | null>(null);
  const [stops, setStops] = useState<RouteStop[]>([]);
  const [orders, setOrders] = useState<StreetOrder[]>([]);

  useEffect(() => {
    fetchActiveShift(session.token).then(setShift).catch(() => {});
  }, [session.token]);

  useEffect(
    () => subscribeRouteStops(session.token, today(), session.staff.id, setStops),
    [session.token, session.staff.id]
  );

  useEffect(() => subscribeStreetOrders(session.token, setOrders), [session.token]);

  useEffect(() => {
    if (!shift || !('geolocation' in navigator)) return;
    const post = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => void postGpsUpdate(session.token, pos.coords.latitude, pos.coords.longitude).catch(() => {}),
        () => {},
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 15000 }
      );
    };
    post();
    const interval = setInterval(post, 20000);
    return () => clearInterval(interval);
  }, [shift, session.token]);

  const refreshOrders = useCallback(() => {
    fetchStreetOrders(session.token).then(setOrders).catch(() => {});
  }, [session.token]);

  const refreshStops = useCallback(() => {
    fetchRouteStops(session.token, today(), session.staff.id).then(setStops).catch(() => {});
  }, [session.token, session.staff.id]);

  async function handleStart() {
    const id = await startShift(session.token, session.staff.id, session.staff.name);
    setShift({ id, courierId: session.staff.id, courierName: session.staff.name, startedAt: Date.now(), completedCount: 0, totalCount: stops.length });
  }

  async function handleEnd() {
    if (!shift) return;
    if (!confirm('¿Terminar el turno?')) return;
    await endShift(session.token, shift.id);
    setShift(null);
  }

  return (
    <div className="app-shell">
      <AppSidebar
        brand="EL MANÁ"
        tagline="Panel de Repartidor"
        sections={sections}
        activeId={section}
        onNavigate={(id) => setSection(id as Section)}
        userLabel={session.staff.name}
        onLogout={onLogout}
      />
      <main className="app-main">
        <div style={{ padding: '28px 32px', maxWidth: 620 }}>
          {section !== 'home' && (
            <h1 style={{ fontSize: 26, fontWeight: 700, color: '#fff', marginBottom: 20 }}>{TITLES[section]}</h1>
          )}
          {section === 'home' && <Home token={session.token} courierName={session.staff.name} shift={shift} stops={stops} onStart={handleStart} onEnd={handleEnd} />}
          {section === 'ruta' && <RutaDelDia session={session} stops={stops} onChanged={refreshStops} />}
          {section === 'pedido' && <PedidoCalle session={session} orders={orders} onOrderCreated={(o) => setOrders((prev) => [o, ...prev])} onOrderChanged={refreshOrders} />}
          {section === 'promos' && <PromosPanel token={session.token} isAdmin={false} />}
          {section === 'cotizaciones' && <CotizacionesPanel token={session.token} />}
          {section === 'camioneta' && <CamionetaPanel token={session.token} mine />}
          {section === 'ventas' && <VentasPanel token={session.token} courier={{ id: session.staff.id, name: session.staff.name }} canDelete={false} />}
          {section === 'clientes' && <ClientesPanel token={session.token} canDelete={false} mineId={session.staff.id} me={session.staff} />}
          {section === 'catalogo' && <CatalogoPanel token={session.token} canEdit={false} />}
          {section === 'cuentas' && <CuentasPanel token={session.token} mineId={session.staff.id} me={session.staff} />}
          {section === 'cobros' && <CobrosForm session={session} />}
          {section === 'atrasados' && <AtrasadosPanel token={session.token} />}
          {section === 'asistente' && <AsistentePanel session={session} compact />}
        </div>
      </main>
    </div>
  );
}
