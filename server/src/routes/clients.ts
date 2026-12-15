import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole, type AuthClaims } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';
import { itemsJsonAgg, installmentsJsonAgg } from '../db/sqlFragments.js';
import { addDays, arToday, collectionsChanged, mondayOf } from '../collections.js';

export const clientsRouter = Router();

// Cada cliente está asignado a un vendedor/repartidor (clients.seller_id) y puede tener además un
// cobrador (clients.collector_id) y una zona. El admin ve todos y los asigna; vendedores y
// repartidores ven y manejan solo los suyos; el cobrador ve todos (sin poder editarlos) para
// cobrarle a cualquiera.

/** Qué clientes ve un usuario: null = todos (admin y cobrador); si no, la columna y el id que lo filtran. */
export function ownScope(user: AuthClaims): { col: 'seller_id' | 'collector_id'; id: string } | null {
  if (user.role === 'admin' || user.role === 'cobrador') return null;
  return { col: 'seller_id', id: user.sub };
}

/** ¿Puede este usuario trabajar con este cliente? (el admin siempre). */
export async function canUseClient(user: AuthClaims, clientId: string): Promise<boolean> {
  const scope = ownScope(user);
  if (!scope) return true;
  const { rows } = await pool.query(`select 1 from clients where id = $1 and ${scope.col} = $2`, [clientId, scope.id]);
  return rows.length > 0;
}

const NOT_YOURS = 'Ese cliente no está asignado a vos. Si lo atendés, pedile al administrador que te lo asigne.';

async function guardClient(req: Request, res: Response): Promise<boolean> {
  if (await canUseClient(req.user!, req.params.id)) return true;
  res.status(403).json({ error: NOT_YOURS });
  return false;
}

/** Valida a quién se asigna (solo vendedores y repartidores activos). Devuelve el nombre o un error. */
async function sellerName(sellerId: string, as: 'seller' | 'collector' = 'seller'): Promise<{ name: string } | { error: string }> {
  const { rows } = await pool.query(`select name, role, active from staff where id = $1`, [sellerId]);
  const s = rows[0];
  if (!s || !s.active) return { error: 'La persona elegida no existe o está desactivada.' };
  if (as === 'seller' && s.role !== 'repartidor' && s.role !== 'vendedor') return { error: 'Los clientes se asignan a un repartidor o a un vendedor.' };
  if (as === 'collector' && s.role !== 'cobrador' && s.role !== 'repartidor' && s.role !== 'vendedor')
    return { error: 'El cobrador tiene que ser un usuario cobrador, repartidor o vendedor.' };
  return { name: s.name };
}

async function zoneExists(zoneId: string): Promise<boolean> {
  const { rows } = await pool.query(`select 1 from zones where id = $1`, [zoneId]);
  return rows.length > 0;
}

const CLIENT_COLUMNS = `c.id, c.name, c.address, c.city, c.phone, c.notes, c.type, c.active, c.dni,
  c.seller_id as "sellerId", st.name as "sellerName", c.collector_id as "collectorId", co.name as "collectorName",
  c.zone_id as "zoneId", z.name as "zoneName"`;
const CLIENT_JOINS = `left join staff st on st.id = c.seller_id left join staff co on co.id = c.collector_id left join zones z on z.id = c.zone_id`;

clientsRouter.get('/clients', requireAuth, async (req, res) => {
  const scope = ownScope(req.user!);
  const { rows } = await pool.query(
    `select ${CLIENT_COLUMNS} from clients c ${CLIENT_JOINS}
     where c.active = true ${scope ? `and c.${scope.col} = $1` : ''} order by c.name`,
    scope ? [scope.id] : []
  );
  res.json({ clients: rows });
});

// ─── Cuentas: saldo de los clientes (ventas cargadas - cobros) ─────────────────

clientsRouter.get('/clients/accounts', requireAuth, requireRole('admin', 'repartidor', 'vendedor', 'cobrador'), async (req, res) => {
  const thisWeek = mondayOf(arToday());
  const scope = ownScope(req.user!);
  // Además del saldo, por cliente: cuándo vence su próxima cuota sin cobrar, cuánto tiene
  // atrasado (vencido en semanas anteriores, igual que el panel Atrasados) y cuánto le vence
  // esta semana. Todo sale de las cuotas todavía sin cobrar del todo.
  const { rows } = await pool.query(
    `
    with open_inst as (
      select s.client_id, si.due_date, si.amount - coalesce(p.paid, 0) as remaining
      from sale_installments si
      join sales s on s.id = si.sale_id
      left join (
        select installment_id, sum(amount) as paid from payments where installment_id is not null group by installment_id
      ) p on p.installment_id = si.id
      where s.client_id is not null and si.due_date is not null and si.amount - coalesce(p.paid, 0) > 0.005
    ), dues as (
      select client_id, next_due,
        sum(remaining) filter (where due_date = next_due) as next_due_amount,
        coalesce(sum(remaining) filter (where due_date < $1::date), 0) as overdue,
        count(*) filter (where due_date < $1::date)::int as overdue_count,
        coalesce(sum(remaining) filter (where due_date >= $1::date and due_date < $2::date), 0) as due_this_week
      from (select *, min(due_date) over (partition by client_id) as next_due from open_inst) x
      group by client_id, next_due
    )
    select c.id, c.name, c.address, c.city, c.phone, c.type, c.dni, z.name as zone, c.zone_id as "zoneId",
      co.name as collector, c.collector_id as "collectorId",
      coalesce(s.total, 0) as charged,
      coalesce(p.total, 0) as paid,
      st.name as seller,
      c.seller_id as "sellerId",
      d.next_due::text as "nextDue",
      d.next_due_amount as "nextDueAmount",
      coalesce(d.overdue, 0) as overdue,
      coalesce(d.overdue_count, 0) as "overdueCount",
      coalesce(d.due_this_week, 0) as "dueThisWeek"
    from clients c
    left join staff st on st.id = c.seller_id
    left join staff co on co.id = c.collector_id
    left join zones z on z.id = c.zone_id
    left join (select client_id, sum(amount) as total from sales where client_id is not null group by client_id) s on s.client_id = c.id
    left join (select client_id, sum(amount) as total from payments where client_id is not null group by client_id) p on p.client_id = c.id
    left join dues d on d.client_id = c.id
    where c.active = true ${scope ? `and c.${scope.col} = $3` : ''}
    order by c.name
  `,
    scope ? [thisWeek, addDays(thisWeek, 7), scope.id] : [thisWeek, addDays(thisWeek, 7)]
  );
  res.json({
    accounts: rows.map((r) => ({
      ...r,
      charged: Number(r.charged),
      paid: Number(r.paid),
      balance: Number(r.charged) - Number(r.paid),
      nextDueAmount: r.nextDueAmount === null ? null : Number(r.nextDueAmount),
      overdue: Number(r.overdue),
      overdueCount: Number(r.overdueCount),
      dueThisWeek: Number(r.dueThisWeek),
    })),
  });
});

// ─── Saldo de un cliente puntual (el admin, o quien lo tiene asignado antes de cobrarle) ─

clientsRouter.get('/clients/:id/balance', requireAuth, async (req, res) => {
  if (!(await guardClient(req, res))) return;
  const { rows } = await pool.query(
    `select
       coalesce((select sum(amount) from sales where client_id = $1), 0) as charged,
       coalesce((select sum(amount) from payments where client_id = $1), 0) as paid`,
    [req.params.id]
  );
  const charged = Number(rows[0].charged);
  const paid = Number(rows[0].paid);
  res.json({ charged, paid, balance: charged - paid });
});

// ─── Detalle de cuenta: ventas y cobros de un cliente ───────────────────────────
// Lo ve el admin y quien tiene asignado el cliente (necesita las cuotas para cobrarle).

clientsRouter.get('/clients/:id/statement', requireAuth, requireRole('admin', 'repartidor', 'vendedor', 'cobrador'), async (req, res) => {
  if (!(await guardClient(req, res))) return;
  const [{ rows: sales }, { rows: payments }] = await Promise.all([
    pool.query(
      `select s.id, s.amount, s.description, s.courier_name as "courierName", s.installments_total as "installmentsTotal",
         s.created_at_ms as "createdAt", ${itemsJsonAgg}, ${installmentsJsonAgg}
       from sales s left join sale_items i on i.sale_id = s.id
       where s.client_id = $1 group by s.id order by s.created_at_ms desc`,
      [req.params.id]
    ),
    pool.query(
      `select id, amount, method, courier_name as "courierName", installment_id as "installmentId", created_at_ms as "createdAt"
       from payments where client_id = $1 order by created_at_ms desc`,
      [req.params.id]
    ),
  ]);
  res.json({
    sales: sales.map((r) => ({
      ...r,
      amount: Number(r.amount),
      createdAt: Number(r.createdAt),
      installmentsTotal: r.installmentsTotal === null ? undefined : Number(r.installmentsTotal),
    })),
    payments: payments.map((r) => ({ ...r, amount: Number(r.amount), createdAt: Number(r.createdAt) })),
  });
});

const clientSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  address: z.string().min(1),
  phone: z.string().optional(),
  notes: z.string().optional(),
  type: z.enum(['cliente', 'taller']).default('cliente'),
  dni: z.string().trim().max(20).nullable().optional(),
  city: z.string().trim().max(80).nullable().optional(),
  zoneId: z.string().nullable().optional(),
  // Solo el admin: a quién se asigna (null = sin asignar). Vendedores y repartidores: siempre a sí mismos.
  sellerId: z.string().nullable().optional(),
  // Solo el admin: cobrador asignado.
  collectorId: z.string().nullable().optional(),
});

/** Datos obligatorios de un cliente nuevo: DNI/CUIT, teléfono, domicilio y ciudad. */
function missingClientData(c: { address?: string; phone?: string; dni?: string | null; city?: string | null }): string[] {
  const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').length;
  const out: string[] = [];
  if (digits(c.dni) < 7) out.push('DNI o CUIT');
  if (digits(c.phone) < 6) out.push('teléfono');
  if (!(c.address ?? '').trim() || (c.address ?? '').trim().toLowerCase() === 'sin domicilio') out.push('domicilio');
  if (!(c.city ?? '').trim()) out.push('ciudad');
  return out;
}

async function checkExtras(user: AuthClaims, c: { zoneId?: string | null; collectorId?: string | null }): Promise<string | null> {
  if (c.zoneId && !(await zoneExists(c.zoneId))) return 'La zona elegida no existe.';
  if (user.role === 'admin' && c.collectorId) {
    const s = await sellerName(c.collectorId, 'collector');
    if ('error' in s) return s.error;
  }
  return null;
}

clientsRouter.post('/clients', requireAuth, requireRole('admin', 'repartidor', 'vendedor'), async (req, res) => {
  const parsed = clientSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const c = parsed.data;
  const user = req.user!;
  const extraErr = await checkExtras(user, c);
  if (extraErr) {
    res.status(400).json({ error: extraErr });
    return;
  }
  const { rows: existing } = await pool.query(`select seller_id, collector_id, zone_id, dni, city from clients where id = $1`, [c.id]);
  // Un cliente nuevo tiene que venir con sus datos completos.
  if (!existing[0]) {
    const missing = missingClientData(c);
    if (missing.length) {
      res.status(400).json({ error: `Faltan datos del cliente: ${missing.join(', ')}.` });
      return;
    }
  }
  if (existing[0] && user.role !== 'admin' && existing[0].seller_id !== user.sub) {
    res.status(403).json({ error: NOT_YOURS });
    return;
  }
  let sellerId: string | null;
  let assignedName: string | null = null;
  if (user.role !== 'admin') {
    sellerId = user.sub;
    assignedName = user.name;
  } else if (c.sellerId) {
    const s = await sellerName(c.sellerId);
    if ('error' in s) {
      res.status(400).json({ error: s.error });
      return;
    }
    sellerId = c.sellerId;
    assignedName = s.name;
  } else {
    // El admin sin elegir: un cliente nuevo queda sin asignar; uno existente conserva el que tenía.
    sellerId = c.sellerId === null ? null : existing[0]?.seller_id ?? null;
  }
  // Zona: la que mandan; si un vendedor carga un cliente sin zona, la primera de sus zonas.
  let zoneId: string | null = c.zoneId !== undefined ? c.zoneId : existing[0]?.zone_id ?? null;
  if (zoneId === null && c.zoneId === undefined && user.role !== 'admin') {
    const { rows: z } = await pool.query(`select zone_id from staff_zones where staff_id = $1 limit 1`, [user.sub]);
    zoneId = z[0]?.zone_id ?? null;
  }
  const collectorId = user.role === 'admin' && c.collectorId !== undefined ? c.collectorId : existing[0]?.collector_id ?? null;
  const dni = c.dni !== undefined ? c.dni || null : existing[0]?.dni ?? null;
  const city = c.city !== undefined ? c.city || null : existing[0]?.city ?? null;
  await pool.query(
    `insert into clients (id, name, address, phone, notes, type, seller_id, zone_id, collector_id, dni, city)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (id) do update set
       name = excluded.name, address = excluded.address, phone = excluded.phone,
       notes = excluded.notes, type = excluded.type, seller_id = excluded.seller_id,
       zone_id = excluded.zone_id, collector_id = excluded.collector_id, dni = excluded.dni, city = excluded.city`,
    [c.id, c.name, c.address, c.phone ?? null, c.notes ?? null, c.type, sellerId, zoneId, collectorId, dni, city]
  );
  collectionsChanged();
  await logActivity(user, 'client.create', `Creó/actualizó el cliente ${c.name}${assignedName ? ` (asignado a ${assignedName})` : ''}`);
  res.json({ ok: true });
});

const clientUpdateSchema = clientSchema.omit({ id: true }).partial();

clientsRouter.patch('/clients/:id', requireAuth, requireRole('admin', 'repartidor', 'vendedor'), async (req, res) => {
  const parsed = clientUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const c = parsed.data;
  const { rows } = await pool.query(`select * from clients where id = $1`, [req.params.id]);
  if (rows.length === 0) {
    res.status(404).json({ error: 'Cliente no encontrado.' });
    return;
  }
  const prev = rows[0];
  const user = req.user!;
  if (user.role !== 'admin' && prev.seller_id !== user.sub) {
    res.status(403).json({ error: NOT_YOURS });
    return;
  }
  const extraErr = await checkExtras(user, c);
  if (extraErr) {
    res.status(400).json({ error: extraErr });
    return;
  }
  // Reasignar es solo del admin.
  let sellerId: string | null = prev.seller_id;
  let reassigned = '';
  if (user.role === 'admin' && c.sellerId !== undefined && c.sellerId !== prev.seller_id) {
    if (c.sellerId) {
      const s = await sellerName(c.sellerId);
      if ('error' in s) {
        res.status(400).json({ error: s.error });
        return;
      }
      reassigned = ` y lo asignó a ${s.name}`;
    } else reassigned = ' y lo dejó sin asignar';
    sellerId = c.sellerId;
  }
  const collectorId = user.role === 'admin' && c.collectorId !== undefined ? c.collectorId : prev.collector_id;
  if (collectorId !== prev.collector_id) reassigned += collectorId ? ' (cambió el cobrador)' : ' (sin cobrador)';
  await pool.query(
    `update clients set name=$2, address=$3, phone=$4, notes=$5, type=$6, seller_id=$7, zone_id=$8, collector_id=$9, dni=$10, city=$11 where id=$1`,
    [
      req.params.id,
      c.name ?? prev.name,
      c.address ?? prev.address,
      c.phone ?? prev.phone,
      c.notes ?? prev.notes,
      c.type ?? prev.type,
      sellerId,
      c.zoneId !== undefined ? c.zoneId : prev.zone_id,
      collectorId,
      c.dni !== undefined ? c.dni || null : prev.dni,
      c.city !== undefined ? c.city || null : prev.city,
    ]
  );
  if (reassigned) collectionsChanged();
  await logActivity(user, 'client.update', `Editó el cliente ${c.name ?? prev.name}${reassigned}`);
  res.json({ ok: true });
});

// Asignar varios clientes de una vez (por ejemplo, pasar la cartera de un repartidor a otro).
// field: qué se asigna — el vendedor (por defecto), el cobrador o la zona.
const assignSchema = z.object({
  clientIds: z.array(z.string().min(1)).min(1).max(5000),
  sellerId: z.string().nullable(),
  field: z.enum(['seller', 'collector', 'zone']).default('seller'),
});

clientsRouter.post('/clients/assign', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const { clientIds, sellerId, field } = parsed.data;
  let name = field === 'zone' ? 'ninguna zona' : 'nadie (sin asignar)';
  if (sellerId && field === 'zone') {
    const { rows: z } = await pool.query(`select name from zones where id = $1`, [sellerId]);
    if (!z[0]) {
      res.status(400).json({ error: 'La zona elegida no existe.' });
      return;
    }
    name = `la zona ${z[0].name}`;
  } else if (sellerId) {
    const s = await sellerName(sellerId, field === 'collector' ? 'collector' : 'seller');
    if ('error' in s) {
      res.status(400).json({ error: s.error });
      return;
    }
    name = s.name;
  }
  const col = field === 'zone' ? 'zone_id' : field === 'collector' ? 'collector_id' : 'seller_id';
  const upd = await pool.query(`update clients set ${col} = $2 where id = any($1::text[]) and active`, [clientIds, sellerId]);
  collectionsChanged();
  const what = field === 'zone' ? 'Pasó' : field === 'collector' ? 'Asignó para cobrar' : 'Asignó';
  await logActivity(req.user!, 'client.update', `${what} ${upd.rowCount} clientes a ${name}`);
  res.json({ updated: upd.rowCount });
});

clientsRouter.delete('/clients/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const prev = await pool.query(`select name from clients where id = $1`, [req.params.id]);
  const del = await pool.query(`update clients set active = false where id = $1`, [req.params.id]);
  if (del.rowCount === 0) {
    res.status(404).json({ error: 'Cliente no encontrado.' });
    return;
  }
  await logActivity(req.user!, 'client.delete', `Eliminó el cliente ${prev.rows[0]?.name ?? req.params.id}`);
  res.json({ ok: true });
});
