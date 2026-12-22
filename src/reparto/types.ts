export type StreetOrderStatus = 'pendiente' | 'visto' | 'nota' | 'armado' | 'retirado' | 'cancelado';

export interface StreetOrderItem {
  code?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  /** Si el renglón es una promo (solo en ventas). */
  promoId?: string;
  /** Productos que lleva cada promo vendida. */
  components?: { code: string; description: string; quantity: number }[];
}

export interface NearbyClient {
  name: string;
  address: string;
}

export interface StreetOrder {
  id: string;
  streetKey: string;
  streetLabel: string;
  courierId: string;
  courierName: string;
  items: StreetOrderItem[];
  total: number;
  notes?: string;
  nearbyClients: NearbyClient[];
  clientName?: string;
  clientPhone?: string;
  status: StreetOrderStatus;
  createdAt: number;
}

/**
 * admin: todo · repartidor: vende, cobra y reparte · vendedor: vende y cobra (sin reparto) ·
 * cobrador: cuentas corrientes, atrasados y objetivo de sus clientes · transporte: entregas.
 */
export type StaffRole = 'admin' | 'repartidor' | 'vendedor' | 'cobrador' | 'transporte';

export const ROLE_LABEL: Record<StaffRole, string> = {
  admin: 'Administrador',
  repartidor: 'Repartidor',
  vendedor: 'Vendedor',
  cobrador: 'Cobrador',
  transporte: 'Transporte',
};

export interface Staff {
  id: string;
  name: string;
  role: StaffRole;
}

export interface Session {
  token: string;
  staff: Staff;
}

// ─── Clientes de reparto ────────────────────────────────────────────────────

export type FieldClientType = 'cliente' | 'taller';

export interface FieldClient {
  id: string;
  name: string;
  address: string;
  phone?: string;
  notes?: string;
  type: FieldClientType;
  active: boolean;
  /** Repartidor o vendedor que tiene asignado el cliente (null = sin asignar, solo lo ve el admin). */
  sellerId?: string | null;
  sellerName?: string | null;
  dni?: string | null;
  /** Ciudad o localidad. */
  city?: string | null;
  zoneId?: string | null;
  zoneName?: string | null;
  /** Cobrador asignado (además del vendedor). */
  collectorId?: string | null;
  collectorName?: string | null;
}

// ─── Catálogo de reparto ────────────────────────────────────────────────────

export interface CatalogProduct {
  code: string;
  description: string;
  unitPrice: number;
  stock: number;
  costPrice?: number;
  ivaRate: number;
  /** De qué proveedor sale (solo llega para el admin). */
  supplier?: string;
  /** Para quien vende a precio mayorista: el precio de lista (unitPrice ya es el mayorista). */
  listPrice?: number;
  /** Solo admin: precio mayorista. */
  wholesalePrice?: number;
  /** Cuántas lleva en su camioneta quien consulta. */
  vanQuantity?: number;
}

// ─── Rutas del día ──────────────────────────────────────────────────────────

export type RouteStopStatus = 'pendiente' | 'en_camino' | 'entregado' | 'problema';

export interface RouteStop {
  id: string;
  courierId: string;
  courierName: string;
  clientId: string;
  clientName: string;
  clientAddress: string;
  orderNum: number;
  status: RouteStopStatus;
  adminNotes?: string;
  courierNotes?: string;
  scheduledDate: string;
  arrivedAt?: number;
  leftAt?: number;
}

// ─── Turnos ─────────────────────────────────────────────────────────────────

export interface Shift {
  id: string;
  courierId: string;
  courierName: string;
  startedAt: number;
  endedAt?: number;
  completedCount: number;
  totalCount: number;
  minutesOnRoute?: number;
}

// ─── Cobros ─────────────────────────────────────────────────────────────────

export type PaymentMethod = 'efectivo' | 'transferencia' | 'cheque' | 'echeq' | 'otro';

export interface Payment {
  id: string;
  clientId?: string;
  clientName: string;
  courierId: string;
  courierName: string;
  amount: number;
  method: PaymentMethod;
  checkNumber?: string;
  bank?: string;
  /** Fecha de cobro de un cheque o echeq (AAAA-MM-DD). */
  checkDueDate?: string | null;
  /** Si se cobró al hacer la venta. */
  saleId?: string | null;
  notes?: string;
  installmentId?: string;
  createdAt: number;
  /** Vendedor al que pertenece el cliente (puede no ser quien cobró). */
  sellerId?: string | null;
  sellerName?: string | null;
}

// ─── Camioneta ──────────────────────────────────────────────────────────────

export type VanMovementKind = 'carga' | 'devolucion' | 'muestra' | 'venta' | 'anulacion';

export interface VanItem {
  code: string;
  description: string;
  unitPrice: number;
  quantity: number;
}

export interface VanMovement {
  id: string;
  code: string;
  description: string;
  quantity: number;
  kind: VanMovementKind;
  courierId?: string;
  courierName?: string;
  notes?: string;
  staffName: string;
  createdAt: number;
}

// ─── Equipo ─────────────────────────────────────────────────────────────────

export interface TeamMember {
  id: string;
  name: string;
  role: StaffRole;
  active: boolean;
  /** Vende a precio mayorista. */
  wholesale: boolean;
  zoneIds: string[];
}

// ─── Trackers GPS físicos ───────────────────────────────────────────────────

export interface Tracker {
  imei: string;
  courierId: string;
  name: string;
  active: boolean;
  lastContact?: number;
}

export interface LivePosition {
  courierId: string;
  courierName: string;
  lat: number;
  lng: number;
  timestampMs: number;
}

// ─── Planificación ──────────────────────────────────────────────────────────

export interface DeliveryList {
  id: string;
  name: string;
  weekdays: number[];
  courierId?: string;
  courierName?: string;
  clientCount: number;
}

export interface DeliveryListClient {
  id: string;
  name: string;
  address: string;
  orderNum: number;
}

// ─── Historial ──────────────────────────────────────────────────────────────

export interface ShiftStop {
  clientName: string;
  clientAddress: string;
  status: RouteStopStatus;
  adminNotes?: string;
  courierNotes?: string;
  arrivedAt?: number;
  leftAt?: number;
}

// ─── Ventas (cargos a cuenta de cliente) ─────────────────────────────────────

export interface SaleInstallment {
  id: string;
  number: number;
  amount: number;
  dueDate?: string;
  paid: number;
  /** Cobros aplicados a esta cuota (cuánto de cada uno). */
  payments?: { paymentId: string; amount: number; createdAt: number }[];
}

export interface Sale {
  id: string;
  clientId?: string;
  clientName: string;
  courierId: string;
  courierName: string;
  amount: number;
  description?: string;
  items: StreetOrderItem[];
  installmentsTotal?: number;
  installments: SaleInstallment[];
  createdAt: number;
  /** a_entregar = la tiene que llevar Transporte. */
  deliveryStatus?: 'a_entregar' | 'entregada';
  deliveredAt?: number;
  deliveredByName?: string | null;
}

// ─── Cotizaciones (no descuentan stock ni afectan la cuenta corriente) ───────

export interface Quote {
  id: string;
  clientName?: string;
  staffName: string;
  items: StreetOrderItem[];
  total: number;
  notes?: string;
  createdAt: number;
}

// ─── Cuentas de clientes ──────────────────────────────────────────────────────

export interface ClientAccount {
  id: string;
  name: string;
  address: string;
  city?: string | null;
  phone?: string;
  dni?: string | null;
  type: FieldClientType;
  charged: number;
  paid: number;
  balance: number;
  /** Repartidor o vendedor que tiene asignado el cliente. */
  seller?: string | null;
  sellerId?: string | null;
  /** Vencimiento (AAAA-MM-DD) de la cuota sin cobrar más próxima, y cuánto vence ese día. */
  nextDue?: string | null;
  nextDueAmount?: number | null;
  /** Cuotas vencidas en semanas anteriores y todavía sin cobrar (igual que el panel Atrasados). */
  overdue: number;
  overdueCount: number;
  /** Lo que le vence esta semana (lunes a domingo). */
  dueThisWeek: number;
}

export interface ClientStatementEntry {
  id: string;
  amount: number;
  createdAt: number;
  courierName: string;
  courierId?: string;
  description?: string;
  method?: PaymentMethod;
  items?: StreetOrderItem[];
  installmentsTotal?: number;
  installments?: SaleInstallment[];
  installmentId?: string;
  notes?: string | null;
}

export interface ClientStatement {
  sales: ClientStatementEntry[];
  payments: ClientStatementEntry[];
}

// ─── Objetivos de repartidores ────────────────────────────────────────────────

export interface WeeklyGoal {
  weekStart: string;
  weekEnd: string;
  state: 'pasada' | 'actual' | 'futura';
  /** Cuotas que vencen esa semana. */
  due: number;
  /** Lo que venía sin cobrar de semanas anteriores. */
  carry: number;
  target: number;
  collected: number;
  /** Lo que falta cobrar (target - collected, nunca negativo). */
  pending: number;
}

export interface CourierWeeklyGoals {
  courierId: string;
  courierName: string;
  weeks: WeeklyGoal[];
}

// ─── Atrasados ────────────────────────────────────────────────────────────────

export interface OverdueInstallment {
  id: string;
  saleId: string;
  number: number;
  total: number;
  dueDate: string;
  weeksLate: number;
  amount: number;
  paid: number;
  remaining: number;
  courierName: string;
  /** De qué fue la venta (descripción o productos). */
  saleDetail?: string | null;
}

export interface OverdueClient {
  clientId: string | null;
  clientName: string;
  courierNames: string[];
  overdueCount: number;
  totalRemaining: number;
  maxWeeksLate: number;
  installments: OverdueInstallment[];
}

export interface OverdueReport {
  clients: OverdueClient[];
  totalRemaining: number;
  totalInstallments: number;
}

// ─── Proveedores y deudas ──────────────────────────────────────────────────────

export interface Supplier {
  id: string;
  name: string;
  phone?: string;
  notes?: string;
  active: boolean;
}

export type SupplierDebtStatus = 'pendiente' | 'pagado';
export type SupplierPaymentMethod = 'efectivo' | 'transferencia' | 'cheque' | 'echeq' | 'otro';

export interface SupplierDebt {
  id: string;
  supplierId: string;
  supplierName: string;
  invoiceNumber?: string;
  amount: number;
  issueDate?: string;
  dueDate?: string;
  status: SupplierDebtStatus;
  paymentMethod?: SupplierPaymentMethod;
  echeqNumber?: string;
  echeqDate?: string;
  notes?: string;
  createdAt: number;
}

// ─── Estadísticas / proyecciones (admin) ───────────────────────────────────────

export interface StatsPeriod {
  actualCobros: number;
  actualVentas: number;
  proyeccionCobros: number;
  proyeccionVentas: number;
}

export interface Stats {
  avgDailyCobros: number;
  avgDailyVentas: number;
  semana: StatsPeriod;
  mes: StatsPeriod;
}

// ─── Log de actividad ──────────────────────────────────────────────────────────

export interface ActivityLogEntry {
  id: string;
  staffId: string;
  staffName: string;
  staffRole: StaffRole;
  action: string;
  summary: string;
  createdAt: number;
}

// ─── Asistente de IA ────────────────────────────────────────────────────────────

export type AiAccess = 'off' | 'read' | 'write';

export interface AiMe {
  enabled: boolean;
  globallyEnabled: boolean;
  access: AiAccess;
  apiConfigured: boolean;
  requireConfirmation: boolean;
  model: { id: string; name: string } | null;
  spentUsd: number;
  limitUsd: number | null;
}

export interface AiConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  hasPending: boolean;
}

export type AiToolStatus = 'ok' | 'error' | 'cancelado' | 'pendiente' | 'running';

export type AiChatItem =
  | { kind: 'user'; id: string; text: string; at?: number; attachments?: { id: string; name: string }[] }
  | { kind: 'assistant'; id: string; text: string; at?: number }
  | { kind: 'tool'; id: string; name: string; label: string; status: AiToolStatus; summary?: string }
  | { kind: 'error'; id: string; text: string };

export interface AiConfirmAction {
  id: string;
  title: string;
  details: string[];
  warning?: string;
}

export interface AiConversation {
  id: string;
  title: string;
  items: AiChatItem[];
  pending: AiConfirmAction[] | null;
  contextTokens: number;
  running: boolean;
  roleChanged: boolean;
}

export type AiEvent =
  | { type: 'iteration' }
  | { type: 'retry' }
  | { type: 'text'; text: string }
  | { type: 'tool_start'; id: string; name: string; label: string }
  | { type: 'tool_end'; id: string; status: 'ok' | 'error' | 'cancelado'; summary: string }
  | { type: 'confirm'; actions: AiConfirmAction[] }
  | { type: 'usage'; costUsd: number; spentUsd: number; limitUsd: number | null }
  | { type: 'error'; message: string }
  | { type: 'done' };

export type AiEffort = 'auto' | 'low' | 'medium' | 'high';
export type AiLimitMode = 'default' | 'none' | 'custom';

export interface AiSettings {
  enabled: boolean;
  defaultModel: string;
  effort: AiEffort;
  requireConfirmation: boolean;
  globalMonthlyLimitUsd: number | null;
  defaultUserLimitUsd: number | null;
}

export interface AiModelInfo {
  id: string;
  name: string;
  bestFor: string;
  description: string;
  goodAt: string[];
  notIdealFor: string;
  speed: string;
  inputPerMTok: number;
  outputPerMTok: number;
  recommended?: boolean;
  note?: string;
  typicalQuestionUsd: number;
}

export interface AiUserRow {
  id: string;
  name: string;
  role: StaffRole;
  active: boolean;
  access: AiAccess | 'default';
  effectiveAccess: AiAccess;
  defaultAccess: AiAccess;
  model: string | null;
  effectiveModel: string;
  limitMode: AiLimitMode;
  customLimitUsd: number | null;
  limitUsd: number | null;
  spentUsd: number;
  spentPrevUsd: number;
  callsThisMonth: number;
  lastUsedAt: number | null;
}

export interface AiOverview {
  settings: AiSettings;
  apiConfigured: boolean;
  models: AiModelInfo[];
  users: AiUserRow[];
  totals: { spentUsd: number; spentPrevUsd: number };
  byModel: { model: string; name: string; costUsd: number; calls: number; inputTokens: number; outputTokens: number }[];
}

// ─── Tienda online ──────────────────────────────────────────────────────────

export type WebOrderStatus = 'nuevo' | 'confirmado' | 'preparando' | 'enviado' | 'entregado' | 'cancelado';

export interface WebOrderItem {
  code: string;
  name: string;
  qty: number;
  unitPrice: number;
  subtotal: number;
}

export interface WebOrder {
  id: number;
  status: WebOrderStatus;
  name: string;
  phone: string;
  email: string | null;
  delivery: 'envio' | 'retiro';
  address: string | null;
  city: string | null;
  payment: 'tarjeta' | 'transferencia' | 'efectivo';
  notes: string | null;
  items: WebOrderItem[];
  subtotal: number;
  discount: number;
  total: number;
  adminNotes: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WebProduct {
  code: string;
  description: string;
  webName: string | null;
  brand: string | null;
  category: string | null;
  published: boolean;
  offerPct: number | null;
  featured: boolean;
  rank: number | null;
  price: number;
  supplier: string | null;
  image: string | null;
}

export interface WebCategory {
  slug: string;
  name: string;
}

export interface WebSettings {
  cuotas: number;
  transferPct: number;
  whatsapp: string;
  shippingNote: string;
}

export type WebProductPatch = Partial<{
  published: boolean;
  name: string | null;
  brand: string | null;
  category: string | null;
  offerPct: number | null;
  featured: boolean;
  rank: number | null;
}>;

// ─── Promos ─────────────────────────────────────────────────────────────────

export interface PromoItem {
  code: string;
  description: string;
  quantity: number;
  unitPrice: number;
  stock: number;
  active: boolean;
}

export interface Promo {
  id: string;
  name: string;
  description: string | null;
  price: number;
  /** Suma de los productos sueltos, a precio de hoy. */
  normalPrice: number;
  discountPct: number;
  /** null = para todos los vendedores. */
  ownerId: string | null;
  ownerName: string | null;
  createdBy: string;
  createdByName: string;
  active: boolean;
  validUntil: string | null;
  expired: boolean;
  /** Activa, vigente y con todos sus productos en el catálogo. */
  usable: boolean;
  /** Cuántas promos alcanzan con el stock actual. */
  available: number;
  sold: number;
  canEdit: boolean;
  items: PromoItem[];
  /** Solo admin: costo con IVA y ganancia. */
  cost?: number;
  profit?: number;
  createdAt: number;
  updatedAt: number;
}

export interface PromoInput {
  name: string;
  description?: string | null;
  price: number;
  items: { code: string; quantity: number }[];
  validUntil?: string | null;
  ownerId?: string | null;
  active?: boolean;
}

// ─── Zonas, camionetas y entregas ───────────────────────────────────────────

export interface Zone {
  id: string;
  name: string;
  active: boolean;
  clients: number;
}

export interface VanSummary {
  id: string;
  name: string;
  role: StaffRole;
  units: number;
  products: number;
  value: number;
}

export type DeliveryStatus = 'a_entregar' | 'entregada';

export interface Delivery extends Sale {
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  zoneId?: string | null;
  zoneName?: string | null;
  deliveryNotes?: string | null;
}
