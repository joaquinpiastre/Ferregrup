import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole, type AuthClaims } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';
import { itemsJsonAgg, installmentsJsonAgg } from '../db/sqlFragments.js';
import { addDays, arToday, collectionsChanged, mondayOf } from '../collections.js';

export const clientsRouter = Router();

// Cada cliente está asignado a un vendedor/repartidor (clients.seller_id). El admin ve todos y
// los asigna; vendedores y repartidores ven y manejan solo los suyos.

/** null = admin (ve todo); si no, el id del usuario, que solo ve sus clientes. */
export const ownScope = (user: AuthClaims): string | null => (user.role === 'admin' ? null : user.sub);

/** ¿Puede este usuario trabajar con este cliente? (el admin siempre). */
export async function canUseClient(user: AuthClaims, clientId: string): Promise<boolean> {
  if (user.role === 'admin') return true;
  const { rows } = await pool.query(`select 1 from clients where id = $1 and seller_id = $2`, [clientId, user.sub]);
  return rows.length > 0;
}

const NOT_YOURS = 'Ese cliente no está asignado a vos. Si lo atendés, pedile al administrador que te lo asigne.';

async function guardClient(req: Request, res: Response): Promise<boolean> {
  if (await canUseClient(req.user!, req.params.id)) return true;
  res.status(403).json({ error: NOT_YOURS });
  return false;
}

/** Valida a quién se asigna (solo vendedores y repartidores activos). Devuelve el nombre o un error. */
async function sellerName(sellerId: string): Promise<{ name: string } | { error: string }> {
  const { rows } = await pool.query(`select name, role, active from staff where id = $1`, [sellerId]);
  const s = rows[0];
  if (!s || !s.active) return { error: 'La persona elegida no existe o está desactivada.' };
  if (s.role !== 'repartidor' && s.role !== 'vendedor') return { error: 'Los clientes se asignan a un repartidor o a un vendedor.' };
  return { name: s.name };
}

clientsRouter.get('/clients', requireAuth, async (req, res) => {
  const scope = ownScope(req.user!);
  const { rows } = await pool.query(
    `select c.id, c.name, c.address, c.phone, c.notes, c.type, c.active, c.seller_id as "sellerId", st.name as "sellerName"
     from clients c left join staff st on st.id = c.seller_id
     where c.active = true ${scope ? 'and c.seller_id = $1' : ''} order by c.name`,
    scope ? [scope] : []
  );
  res.json({ clients: rows });
});

// ─── Cuentas: saldo de los clientes (ventas cargadas - cobros) ─────────────────

clientsRouter.get('/clients/accounts', requireAuth, requireRole('admin', 'repartidor', 'vendedor'), async (req, res) => {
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
    select c.id, c.name, c.address, c.phone, c.type,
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
    left join (select client_id, sum(amount) as total from sales where client_id is not null group by client_id) s on s.client_id = c.id
    left join (select client_id, sum(amount) as total from payments where client_id is not null group by client_id) p on p.client_id = c.id
    left join dues d on d.client_id = c.id
    where c.active = true ${scope ? 'and c.seller_id = $3' : ''}
    order by c.name
  `,
    scope ? [thisWeek, addDays(thisWeek, 7), scope] : [thisWeek, addDays(thisWeek, 7)]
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

clientsRouter.get('/clients/:id/statement', requireAuth, requireRole('admin', 'repartidor', 'vendedor'), async (req, res) => {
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
  // Solo el admin: a quién se asigna (null = sin asignar). Vendedores y repartidores: siempre a sí mismos.
  sellerId: z.string().nullable().optional(),
});

clientsRouter.post('/clients', requireAuth, async (req, res) => {
  const parsed = clientSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const c = parsed.data;
  const user = req.user!;
  const { rows: existing } = await pool.query(`select seller_id from clients where id = $1`, [c.id]);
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
  await pool.query(
    `insert into clients (id, name, address, phone, notes, type, seller_id)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (id) do update set
       name = excluded.name, address = excluded.address, phone = excluded.phone,
       notes = excluded.notes, type = excluded.type, seller_id = excluded.seller_id`,
    [c.id, c.name, c.address, c.phone ?? null, c.notes ?? null, c.type, sellerId]
  );
  collectionsChanged();
  await logActivity(user, 'client.create', `Creó/actualizó el cliente ${c.name}${assignedName ? ` (asignado a ${assignedName})` : ''}`);
  res.json({ ok: true });
});

const clientUpdateSchema = clientSchema.omit({ id: true }).partial();

clientsRouter.patch('/clients/:id', requireAuth, async (req, res) => {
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
  await pool.query(`update clients set name=$2, address=$3, phone=$4, notes=$5, type=$6, seller_id=$7 where id=$1`, [
    req.params.id,
    c.name ?? prev.name,
    c.address ?? prev.address,
    c.phone ?? prev.phone,
    c.notes ?? prev.notes,
    c.type ?? prev.type,
    sellerId,
  ]);
  if (reassigned) collectionsChanged();
  await logActivity(user, 'client.update', `Editó el cliente ${c.name ?? prev.name}${reassigned}`);
  res.json({ ok: true });
});

// Asignar varios clientes de una vez (por ejemplo, pasar la cartera de un repartidor a otro).
const assignSchema = z.object({ clientIds: z.array(z.string().min(1)).min(1).max(5000), sellerId: z.string().nullable() });

clientsRouter.post('/clients/assign', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = assignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const { clientIds, sellerId } = parsed.data;
  let name = 'nadie (sin asignar)';
  if (sellerId) {
    const s = await sellerName(sellerId);
    if ('error' in s) {
      res.status(400).json({ error: s.error });
      return;
    }
    name = s.name;
  }
  const upd = await pool.query(`update clients set seller_id = $2 where id = any($1::text[]) and active`, [clientIds, sellerId]);
  collectionsChanged();
  await logActivity(req.user!, 'client.update', `Asignó ${upd.rowCount} clientes a ${name}`);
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
