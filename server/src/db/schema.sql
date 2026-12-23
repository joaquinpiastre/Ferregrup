create extension if not exists "pgcrypto";

create table if not exists staff (
  id text primary key,
  name text not null,
  pin text not null,
  role text not null check (role in ('superadmin', 'admin', 'repartidor')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- migraciones de roles: 'mostrador' pasó a 'admin', y 'superadmin' también (el admin tiene todo).
-- Roles actuales: 'admin', 'repartidor' (vende, cobra y reparte), 'vendedor' (vende y cobra),
-- 'cobrador' y 'transporte'. La restricción se pone una sola vez, con la lista completa: una
-- restricción intermedia más corta falla apenas existe un cobrador o un transporte y frena el
-- resto de este archivo en cada arranque.
alter table staff drop constraint if exists staff_role_check;
update staff set role = 'admin' where role in ('mostrador', 'superadmin');
alter table staff add constraint staff_role_check check (role in ('admin', 'repartidor', 'vendedor', 'cobrador', 'transporte'));

create table if not exists street_orders (
  id text primary key,
  street_key text not null,
  street_label text not null,
  courier_id text not null references staff(id),
  courier_name text not null,
  total numeric(12,2) not null default 0,
  notes text,
  nearby_clients jsonb not null default '[]'::jsonb,
  client_name text,
  status text not null default 'pendiente'
    check (status in ('pendiente', 'visto', 'nota', 'armado', 'retirado', 'cancelado')),
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_street_orders_status_created
  on street_orders (status, created_at_ms desc);

create table if not exists street_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references street_orders(id) on delete cascade,
  code text,
  description text not null,
  quantity integer not null,
  unit_price numeric(12,2) not null,
  subtotal numeric(12,2) not null
);

-- ─── Clientes de reparto (directorio compartido admin/repartidor) ──────────────

create table if not exists clients (
  id text primary key,
  name text not null,
  address text not null,
  phone text,
  notes text,
  type text not null default 'cliente' check (type in ('cliente', 'taller')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_clients_active on clients (active);

-- ─── Catálogo de productos para reparto (independiente del inventario local) ───

create table if not exists catalog_products (
  code text primary key,
  description text not null,
  unit_price numeric(12,2) not null,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

-- ─── Rutas del día (asignaciones) ──────────────────────────────────────────────

create table if not exists route_stops (
  id text primary key,
  courier_id text not null references staff(id),
  courier_name text not null,
  client_id text not null references clients(id),
  client_name text not null,
  client_address text not null,
  order_num integer not null default 0,
  status text not null default 'pendiente'
    check (status in ('pendiente', 'en_camino', 'entregado', 'problema')),
  admin_notes text,
  courier_notes text,
  scheduled_date date not null,
  arrived_at_ms bigint,
  left_at_ms bigint,
  created_at timestamptz not null default now()
);

create index if not exists idx_route_stops_courier_date
  on route_stops (courier_id, scheduled_date, order_num);

-- ─── Turnos de reparto ──────────────────────────────────────────────────────────

create table if not exists shifts (
  id text primary key,
  courier_id text not null references staff(id),
  courier_name text not null,
  started_at_ms bigint not null,
  ended_at_ms bigint,
  completed_count integer not null default 0,
  total_count integer not null default 0,
  minutes_on_route integer,
  created_at timestamptz not null default now()
);

create index if not exists idx_shifts_courier_started
  on shifts (courier_id, started_at_ms desc);

-- ─── Cobros ─────────────────────────────────────────────────────────────────────

create table if not exists payments (
  id text primary key,
  client_id text,
  client_name text not null,
  courier_id text not null references staff(id),
  courier_name text not null,
  amount numeric(12,2) not null,
  method text not null check (method in ('efectivo', 'transferencia', 'cheque', 'otro')),
  check_number text,
  bank text,
  notes text,
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_payments_created
  on payments (created_at_ms desc);

-- ─── GPS: posiciones y trackers físicos ─────────────────────────────────────────

create table if not exists gps_points (
  id uuid primary key default gen_random_uuid(),
  courier_id text not null references staff(id),
  lat double precision not null,
  lng double precision not null,
  timestamp_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_gps_points_courier_ts
  on gps_points (courier_id, timestamp_ms desc);

create table if not exists trackers (
  imei text primary key,
  courier_id text not null references staff(id),
  name text not null,
  active boolean not null default true,
  last_contact_ms bigint,
  created_at timestamptz not null default now()
);

-- ─── Planificación: listas semanales de clientes ────────────────────────────────

create table if not exists delivery_lists (
  id text primary key,
  name text not null,
  weekdays integer[] not null default '{}',
  courier_id text references staff(id),
  courier_name text,
  created_at timestamptz not null default now()
);

create table if not exists delivery_list_clients (
  list_id text not null references delivery_lists(id) on delete cascade,
  client_id text not null references clients(id) on delete cascade,
  order_num integer not null default 0,
  primary key (list_id, client_id)
);

-- ─── Ventas (cargos a cuenta de un cliente, asignados a un repartidor) ──────────
-- Junto con "payments" (cobros) arman la cuenta corriente del cliente y el
-- avance de los objetivos de venta/cobro de cada repartidor.

create table if not exists sales (
  id text primary key,
  client_id text references clients(id),
  client_name text not null,
  courier_id text not null references staff(id),
  courier_name text not null,
  amount numeric(12,2) not null,
  description text,
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_sales_client on sales (client_id);
create index if not exists idx_sales_courier_created on sales (courier_id, created_at_ms desc);

-- ─── Objetivos de repartidores (semanales / mensuales) ──────────────────────────

create table if not exists courier_goals (
  id text primary key,
  courier_id text not null references staff(id),
  courier_name text not null,
  period_type text not null check (period_type in ('semanal', 'mensual')),
  period_start date not null,
  target_amount numeric(12,2) not null,
  metric text not null default 'ambos' check (metric in ('cobros', 'ventas', 'ambos')),
  created_at timestamptz not null default now(),
  unique (courier_id, period_type, period_start)
);

-- ─── Proveedores y deudas con proveedores ───────────────────────────────────────

create table if not exists suppliers (
  id text primary key,
  name text not null,
  phone text,
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists supplier_debts (
  id text primary key,
  supplier_id text not null references suppliers(id),
  supplier_name text not null,
  invoice_number text,
  amount numeric(12,2) not null,
  issue_date date,
  due_date date,
  status text not null default 'pendiente' check (status in ('pendiente', 'pagado')),
  payment_method text check (payment_method in ('efectivo', 'transferencia', 'cheque', 'echeq', 'otro')),
  echeq_number text,
  echeq_date date,
  paid_at_ms bigint,
  notes text,
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_supplier_debts_supplier on supplier_debts (supplier_id);
create index if not exists idx_supplier_debts_status on supplier_debts (status, due_date);

-- ─── Log de actividad (auditoría) ───────────────────────────────────────────────

create table if not exists activity_log (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null references staff(id),
  staff_name text not null,
  staff_role text not null,
  action text not null,
  summary text not null,
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_activity_log_created on activity_log (created_at_ms desc);
create index if not exists idx_activity_log_staff on activity_log (staff_id, created_at_ms desc);

-- ─── Stock, costo e IVA por producto ────────────────────────────────────────────

alter table catalog_products add column if not exists stock integer not null default 0;
alter table catalog_products add column if not exists cost_price numeric(12,2);
alter table catalog_products add column if not exists iva_rate numeric(5,2) not null default 21;
-- De qué proveedor (de qué lista) sale el producto. Como el costo, lo ve solo el admin.
alter table catalog_products add column if not exists supplier text;

-- ─── Ítems de venta (las ventas ahora son por producto, no un monto suelto) ─────

create table if not exists sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id text not null references sales(id) on delete cascade,
  code text,
  description text not null,
  quantity integer not null,
  unit_price numeric(12,2) not null,
  subtotal numeric(12,2) not null
);

create index if not exists idx_sale_items_sale on sale_items (sale_id);

-- ─── Cotizaciones (como una venta, pero no descuentan stock ni afectan cuentas) ─

create table if not exists quotes (
  id text primary key,
  client_id text references clients(id),
  client_name text,
  staff_id text not null references staff(id),
  staff_name text not null,
  total numeric(12,2) not null default 0,
  notes text,
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create table if not exists quote_items (
  id uuid primary key default gen_random_uuid(),
  quote_id text not null references quotes(id) on delete cascade,
  code text,
  description text not null,
  quantity integer not null,
  unit_price numeric(12,2) not null,
  subtotal numeric(12,2) not null
);

create index if not exists idx_quotes_created on quotes (created_at_ms desc);

-- ─── Ventas en cuotas ────────────────────────────────────────────────────────
-- Una venta se puede dividir en N cuotas (partes iguales, con vencimiento semanal
-- a partir de la fecha de la 1ra). El total de la venta (sales.amount) no cambia;
-- las cuotas son solo el desglose de cómo se va a cobrar. Un cobro puede apuntar
-- a una cuota puntual (payments.installment_id) para saber qué está pagado.

alter table sales add column if not exists installments_total integer;

create table if not exists sale_installments (
  id text primary key,
  sale_id text not null references sales(id) on delete cascade,
  number integer not null,
  amount numeric(12,2) not null,
  due_date date,
  created_at timestamptz not null default now(),
  unique (sale_id, number)
);

create index if not exists idx_sale_installments_sale on sale_installments (sale_id, number);

alter table payments add column if not exists installment_id text references sale_installments(id) on delete set null;

create index if not exists idx_payments_installment on payments (installment_id);

-- Orden estable de los ítems en una venta/cotización: sin esto, json_agg los devuelve
-- en un orden no garantizado y un recibo puede mostrar los productos mezclados.
alter table sale_items add column if not exists position integer not null default 0;
alter table quote_items add column if not exists position integer not null default 0;

-- ─── Camioneta: stock de mercadería que se llevan los repartidores ──────────────
-- La mercadería que sube a la camioneta sale del stock del depósito (catalog_products.stock)
-- y queda acá hasta que se devuelve al depósito o se da de baja como muestra.

create table if not exists van_stock (
  code text primary key references catalog_products(code),
  quantity integer not null default 0
);

create table if not exists van_movements (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  description text not null,
  quantity integer not null,
  kind text not null check (kind in ('carga', 'devolucion', 'muestra')),
  courier_id text references staff(id),
  courier_name text,
  notes text,
  staff_id text not null references staff(id),
  staff_name text not null,
  created_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_van_movements_created on van_movements (created_at_ms desc);

-- ─── Asistente de IA ────────────────────────────────────────────────────────────
-- Cada usuario tiene sus propias conversaciones; el admin elige el modelo, quién puede
-- usarlo (sin acceso / solo consultas / consultas y cambios) y cuánto puede gastar por mes.
-- La IA solo toca datos del negocio a través de las mismas rutas de la API (nunca el código).

create table if not exists ai_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default true,
  default_model text not null default 'claude-opus-5-5',
  effort text not null default 'auto' check (effort in ('auto', 'low', 'medium', 'high')),
  require_confirmation boolean not null default true,
  global_monthly_limit_usd numeric(12,4),
  default_user_limit_usd numeric(12,4) default 5,
  updated_at timestamptz not null default now()
);

insert into ai_settings (id) values (1) on conflict (id) do nothing;

create table if not exists ai_user_settings (
  staff_id text primary key references staff(id),
  -- null = el acceso por defecto de su rol (admin: cambios, repartidor: solo consultas)
  access text check (access in ('off', 'read', 'write')),
  -- null = el modelo por defecto
  model text,
  -- 'default' = el límite general por usuario, 'none' = sin límite, 'custom' = monthly_limit_usd
  limit_mode text not null default 'default' check (limit_mode in ('default', 'none', 'custom')),
  monthly_limit_usd numeric(12,4),
  updated_at timestamptz not null default now()
);

create table if not exists ai_conversations (
  id text primary key,
  staff_id text not null references staff(id),
  staff_role text not null,
  title text not null default 'Nueva conversación',
  -- Se congela al crear la conversación: cambiarlo a mitad de charla invalida el
  -- razonamiento guardado de los turnos anteriores y el caché de prompts.
  system_prompt text not null,
  -- Cambios propuestos por la IA esperando que el usuario los confirme.
  pending json,
  -- Tamaño del contexto en la última respuesta (para sugerir empezar un chat nuevo).
  context_tokens integer not null default 0,
  created_at_ms bigint not null,
  updated_at_ms bigint not null
);

create index if not exists idx_ai_conversations_staff on ai_conversations (staff_id, updated_at_ms desc);

-- Historial tal cual se le manda a la API (solo se agregan filas, nunca se editan).
-- Es `json` y no `jsonb` a propósito: jsonb reordena las claves de los objetos y el historial
-- tiene que volver idéntico (el caché de prompts y el razonamiento guardado dependen de eso).
create table if not exists ai_messages (
  id bigserial primary key,
  conversation_id text not null references ai_conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content json not null,
  meta json,
  created_at_ms bigint not null
);

create index if not exists idx_ai_messages_conversation on ai_messages (conversation_id, id);

-- Consumo por llamada a la API (sin FK a la conversación: el gasto queda aunque se borre el chat).
create table if not exists ai_usage (
  id bigserial primary key,
  staff_id text not null references staff(id),
  conversation_id text,
  model text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_usd numeric(12,6) not null,
  created_at_ms bigint not null
);

create index if not exists idx_ai_usage_staff_created on ai_usage (staff_id, created_at_ms desc);
create index if not exists idx_ai_usage_created on ai_usage (created_at_ms desc);

-- ─── Archivos adjuntos (por ahora: listas de precios que se le pasan a la IA) ───
-- Se guardan en la base porque el disco del servidor se borra en cada despliegue.
-- Se borran solos a los 30 días.
create table if not exists uploaded_files (
  id text primary key,
  staff_id text not null references staff(id),
  file_name text not null,
  mime text,
  size integer not null,
  data bytea not null,
  created_at_ms bigint not null
);

create index if not exists idx_uploaded_files_staff on uploaded_files (staff_id, created_at_ms desc);

-- ─── Tienda online (distribuidoraelmana.com.ar) ─────────────────────────────────
-- Qué productos del catálogo se publican y cómo se muestran. El precio es siempre el del
-- catálogo (unit_price): si se actualiza la lista del proveedor, la tienda se actualiza sola.
alter table catalog_products add column if not exists web_published boolean not null default false;
alter table catalog_products add column if not exists web_name text;
alter table catalog_products add column if not exists web_brand text;
alter table catalog_products add column if not exists web_category text;
alter table catalog_products add column if not exists web_offer_pct numeric(5,2);
alter table catalog_products add column if not exists web_featured boolean not null default false;
alter table catalog_products add column if not exists web_rank integer;
create index if not exists idx_catalog_web_published on catalog_products (web_published) where web_published;

-- Fotos de los productos de la tienda (en la base: el disco del servidor no sobrevive a un despliegue).
create table if not exists web_images (
  id bigserial primary key,
  code text not null unique,
  mime text not null,
  data bytea not null,
  updated_at_ms bigint not null
);

-- Pedidos que entran por la tienda. No hay pago online: se coordina por WhatsApp.
create table if not exists web_orders (
  id bigserial primary key,
  status text not null default 'nuevo' check (status in ('nuevo', 'confirmado', 'preparando', 'enviado', 'entregado', 'cancelado')),
  customer_name text not null,
  customer_phone text not null,
  customer_email text,
  delivery text not null check (delivery in ('envio', 'retiro')),
  address text,
  city text,
  payment text not null check (payment in ('tarjeta', 'transferencia', 'efectivo')),
  notes text,
  items json not null,
  subtotal numeric(12,2) not null,
  discount numeric(12,2) not null default 0,
  total numeric(12,2) not null,
  ip text,
  admin_notes text,
  created_at_ms bigint not null,
  updated_at_ms bigint not null
);

create index if not exists idx_web_orders_created on web_orders (created_at_ms desc);

-- Ajustes de la tienda (una sola fila).
create table if not exists web_settings (
  id integer primary key default 1 check (id = 1),
  cuotas integer not null default 3,
  transfer_pct numeric(5,2) not null default 0,
  whatsapp text not null default '5492604696700',
  shipping_note text not null default 'Envío a domicilio en San Rafael y alrededores. Retiro sin cargo en Av. Granaderos 575.',
  updated_at_ms bigint
);

insert into web_settings (id) values (1) on conflict (id) do nothing;

-- ─── Promos (combos de productos con un precio especial) ────────────────────────
-- El admin arma promos para todos los vendedores (owner_id null) o para uno en particular;
-- vendedores y repartidores arman las suyas. Al venderse, se descuenta el stock de cada producto.
create table if not exists promos (
  id text primary key,
  name text not null,
  description text,
  price numeric(12,2) not null check (price > 0),
  owner_id text references staff(id),
  owner_name text,
  created_by text not null,
  created_by_name text not null,
  created_by_role text not null,
  active boolean not null default true,
  valid_until date,
  created_at_ms bigint not null,
  updated_at_ms bigint not null
);
create index if not exists idx_promos_owner on promos (owner_id);

create table if not exists promo_items (
  promo_id text not null references promos(id) on delete cascade,
  code text not null references catalog_products(code),
  quantity integer not null check (quantity > 0),
  position integer not null default 0,
  primary key (promo_id, code)
);

-- Un renglón de venta puede ser una promo: guarda qué productos llevaba al venderse
-- (por si después se edita o se borra la promo) para poder devolver el stock si se anula la venta.
alter table sale_items add column if not exists promo_id text;
alter table sale_items add column if not exists components json;

create table if not exists promo_settings (
  id integer primary key default 1 check (id = 1),
  seller_max_discount numeric(5,2) not null default 10,
  updated_at_ms bigint
);
insert into promo_settings (id) values (1) on conflict (id) do nothing;

-- ─── Cliente asignado a un vendedor/repartidor ─────────────────────────────────
-- Cada vendedor y repartidor ve solo sus clientes (y sus cuentas corrientes y atrasados);
-- el admin ve todos y los asigna. Sin asignar (null) = solo lo ve el admin.
alter table clients add column if not exists seller_id text references staff(id);
create index if not exists idx_clients_seller on clients (seller_id);

-- ─── Diciembre 2026: zonas, mayorista, cobrador, transporte, camioneta por persona ─────
-- Roles nuevos: 'cobrador' (cuentas corrientes, atrasados y objetivo de sus clientes) y
-- 'transporte' (entrega las ventas pendientes). Ver staff_role_check más arriba.

-- Quién vende a precio mayorista (los precios que ve en el catálogo y en las ventas).
alter table staff add column if not exists wholesale boolean not null default false;

create table if not exists app_settings (
  id integer primary key default 1 check (id = 1),
  -- Precio mayorista = precio de venta menos este porcentaje.
  wholesale_discount numeric(5,2) not null default 0,
  updated_at_ms bigint
);
insert into app_settings (id) values (1) on conflict (id) do nothing;

-- Zonas de venta (San Rafael, General Alvear, Malargüe…); el admin agrega las que hagan falta.
create table if not exists zones (
  id text primary key,
  name text not null,
  active boolean not null default true,
  created_at_ms bigint not null
);
create table if not exists staff_zones (
  staff_id text not null references staff(id) on delete cascade,
  zone_id text not null references zones(id) on delete cascade,
  primary key (staff_id, zone_id)
);
alter table clients add column if not exists zone_id text references zones(id);
alter table clients add column if not exists dni text;
-- Cobrador asignado (además del vendedor): el cobrador ve y cobra solo a estos clientes.
alter table clients add column if not exists collector_id text references staff(id);
create index if not exists idx_clients_collector on clients (collector_id);
create index if not exists idx_clients_zone on clients (zone_id);

-- Entregas: una venta queda "a entregar" hasta que Transporte la entrega. Las ventas viejas,
-- y las que salen enteras de la camioneta del vendedor, ya están entregadas.
alter table sales add column if not exists delivery_status text not null default 'entregada';
alter table sales drop constraint if exists sales_delivery_status_check;
alter table sales add constraint sales_delivery_status_check check (delivery_status in ('a_entregar', 'entregada'));
alter table sales add column if not exists delivered_at_ms bigint;
alter table sales add column if not exists delivered_by_name text;
alter table sales add column if not exists delivery_notes text;
create index if not exists idx_sales_to_deliver on sales (created_at_ms) where delivery_status = 'a_entregar';

-- Cuánto de cada renglón salió de la camioneta del vendedor (para devolverlo bien si se anula).
alter table sale_items add column if not exists from_van integer not null default 0;

-- Camioneta de cada vendedor/repartidor. La mercadería que se carga sale del depósito.
create table if not exists staff_van (
  staff_id text not null references staff(id),
  code text not null references catalog_products(code),
  quantity integer not null default 0,
  primary key (staff_id, code)
);
alter table van_movements drop constraint if exists van_movements_kind_check;
alter table van_movements add constraint van_movements_kind_check check (kind in ('carga', 'devolucion', 'muestra', 'venta', 'anulacion'));

-- Cobros con echeq y fecha de cobro de cheques/echeqs.
alter table payments drop constraint if exists payments_method_check;
alter table payments add constraint payments_method_check check (method in ('efectivo', 'transferencia', 'cheque', 'echeq', 'otro'));
alter table payments add column if not exists check_due_date date;

-- Teléfono del cliente en el pedido en calle (sale en el remito).
alter table street_orders add column if not exists client_phone text;

-- Cobro hecho en el momento de la venta (contado, cheque o echeq): si se anula la venta, se anula el cobro.
alter table payments add column if not exists sale_id text references sales(id) on delete cascade;

-- Ciudad / localidad del cliente (sale en el remito).
alter table clients add column if not exists city text;

-- ─── Cobros aplicados a cuotas ──────────────────────────────────────────────────
-- Qué parte de cada cobro le toca a cada cuota. Lo calcula el servidor (collections.ts):
-- un cobro va primero a la cuota (o la venta) que se eligió al cargarlo; lo que sobra, y los
-- cobros generales, van a la deuda más vieja sin pagar del cliente. Así un cobro general baja
-- las cuotas atrasadas y lo pagado de más queda para la próxima cuota.
-- Se rehace entero cada vez que cambian ventas, cuotas o cobros (ledger_version lo avisa).

create table if not exists installment_payments (
  payment_id text not null references payments(id) on delete cascade,
  installment_id text not null references sale_installments(id) on delete cascade,
  amount numeric(12,2) not null,
  primary key (payment_id, installment_id)
);

create index if not exists idx_installment_payments_inst on installment_payments (installment_id);

create table if not exists ledger_version (
  id integer primary key,
  v bigint not null default 0,
  computed bigint not null default -1
);

insert into ledger_version (id) values (1) on conflict (id) do nothing;

create or replace function bump_ledger_version() returns trigger language plpgsql as $$
begin
  update ledger_version set v = v + 1 where id = 1;
  return null;
end
$$;

drop trigger if exists trg_ledger_payments on payments;
create trigger trg_ledger_payments after insert or update or delete or truncate on payments
  for each statement execute function bump_ledger_version();
drop trigger if exists trg_ledger_sales on sales;
create trigger trg_ledger_sales after insert or update or delete or truncate on sales
  for each statement execute function bump_ledger_version();
drop trigger if exists trg_ledger_installments on sale_installments;
create trigger trg_ledger_installments after insert or update or delete or truncate on sale_installments
  for each statement execute function bump_ledger_version();

-- Renglones cargados o corregidos a mano desde la cuenta corriente: no movieron stock, así que
-- si se anula la venta tampoco devuelven nada.
alter table sale_items add column if not exists no_stock boolean not null default false;

-- ─── Pesos enteros, sin centavos ────────────────────────────────────────────────
-- El negocio no usa centavos. Estas columnas de plata se guardan sin decimales: cualquier monto
-- que llegue con centavos queda redondeado al peso. Solo cambia la columna la primera vez (si
-- todavía tiene 2 decimales); después no hace nada.
do $$
declare r record;
begin
  for r in
    select c.table_name, c.column_name
    from information_schema.columns c
    where c.table_schema = current_schema()
      and c.data_type = 'numeric' and c.numeric_scale = 2 and c.numeric_precision = 12
      and (c.table_name, c.column_name) in (
        ('catalog_products', 'unit_price'), ('catalog_products', 'cost_price'),
        ('sales', 'amount'), ('sale_items', 'unit_price'), ('sale_items', 'subtotal'),
        ('sale_installments', 'amount'), ('payments', 'amount'), ('installment_payments', 'amount'),
        ('street_orders', 'total'), ('street_order_items', 'unit_price'), ('street_order_items', 'subtotal'),
        ('quotes', 'total'), ('quote_items', 'unit_price'), ('quote_items', 'subtotal'),
        ('promos', 'price'), ('web_orders', 'subtotal'), ('web_orders', 'discount'), ('web_orders', 'total'),
        ('supplier_debts', 'amount'), ('courier_goals', 'target_amount')
      )
  loop
    execute format('alter table %I alter column %I type numeric(12,0)', r.table_name, r.column_name);
  end loop;
end
$$;
