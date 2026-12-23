import { Router } from 'express';
import { z } from 'zod';
import { pesosPositive } from '../money.js';
import { requireAuth, requireRole } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';
import { collectionsChanged } from '../collections.js';
import { canUseClient } from './clients.js';

export const paymentsRouter = Router();

// Cada cobro trae, además de quién lo cargó (courier), de quién es el cliente (su vendedor asignado).
const PAYMENT_LIST_COLUMNS = `p.id, p.client_id as "clientId", p.client_name as "clientName", p.courier_id as "courierId",
  p.courier_name as "courierName", p.amount, p.method, p.check_number as "checkNumber", p.bank, p.notes,
  to_char(p.check_due_date, 'YYYY-MM-DD') as "checkDueDate", p.sale_id as "saleId",
  p.installment_id as "installmentId", p.created_at_ms as "createdAt",
  c.seller_id as "sellerId", st.name as "sellerName"`;
const PAYMENT_LIST_JOINS = `from payments p left join clients c on c.id = p.client_id left join staff st on st.id = c.seller_id`;

paymentsRouter.get('/payments', requireAuth, async (req, res) => {
  const ownOnly = req.user!.role !== 'admin';
  const { rows } = await pool.query(
    ownOnly
      ? `select ${PAYMENT_LIST_COLUMNS} ${PAYMENT_LIST_JOINS} where p.courier_id = $1 order by p.created_at_ms desc limit 200`
      : `select ${PAYMENT_LIST_COLUMNS} ${PAYMENT_LIST_JOINS} order by p.created_at_ms desc limit 3000`,
    ownOnly ? [req.user!.sub] : []
  );
  res.json({ payments: rows.map((r) => ({ ...r, amount: Number(r.amount), createdAt: Number(r.createdAt) })) });
});

const paymentSchema = z.object({
  clientId: z.string().optional(),
  clientName: z.string().min(1),
  courierId: z.string().min(1),
  courierName: z.string().min(1),
  amount: pesosPositive(),
  method: z.enum(['efectivo', 'transferencia', 'cheque', 'echeq', 'otro']),
  checkNumber: z.string().optional(),
  checkDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  bank: z.string().optional(),
  notes: z.string().optional(),
  installmentId: z.string().optional(),
});

paymentsRouter.post('/payments', requireAuth, requireRole('admin', 'repartidor', 'vendedor', 'cobrador'), async (req, res) => {
  const parsed = paymentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const p = parsed.data;
  // Repartidores y vendedores solo cargan cobros a su propio nombre; el admin puede cargarlos a nombre de cualquier integrante del equipo.
  if (req.user!.role !== 'admin') {
    p.courierId = req.user!.sub;
    p.courierName = req.user!.name;
  } else {
    const { rows } = await pool.query(`select name from staff where id = $1`, [p.courierId]);
    if (rows.length === 0) {
      res.status(400).json({ error: 'El repartidor indicado no existe.' });
      return;
    }
    p.courierName = rows[0].name;
  }

  // Repartidores y vendedores solo le cobran a sus clientes.
  if (p.clientId && !(await canUseClient(req.user!, p.clientId))) {
    res.status(403).json({ error: 'Ese cliente no está asignado a vos. Si lo atendés, pedile al administrador que te lo asigne.' });
    return;
  }

  if (p.installmentId) {
    const { rows } = await pool.query(
      `select s.client_id as "clientId" from sale_installments si
       join sales s on s.id = si.sale_id where si.id = $1`,
      [p.installmentId]
    );
    if (rows.length === 0) {
      res.status(400).json({ error: 'La cuota indicada no existe.' });
      return;
    }
    if (p.clientId && rows[0].clientId && rows[0].clientId !== p.clientId) {
      res.status(400).json({ error: 'La cuota no corresponde a ese cliente.' });
      return;
    }
    if (!p.clientId && rows[0].clientId && !(await canUseClient(req.user!, rows[0].clientId))) {
      res.status(403).json({ error: 'Esa cuota es de un cliente que no está asignado a vos.' });
      return;
    }
  }

  const id = `pay-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await pool.query(
    `insert into payments (id, client_id, client_name, courier_id, courier_name, amount, method, check_number, bank, notes, installment_id, created_at_ms, check_due_date)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, p.clientId ?? null, p.clientName, p.courierId, p.courierName, p.amount, p.method, p.checkNumber ?? null, p.bank ?? null, p.notes ?? null, p.installmentId ?? null, Date.now(), p.checkDueDate ?? null]
  );
  collectionsChanged();
  await logActivity(
    req.user!,
    'payment.create',
    `Registró un cobro de ${p.amount} a ${p.clientName} (${p.method})${p.installmentId ? ' aplicado a una cuota' : ''}`
  );
  res.json({ id, createdAt: Date.now() });
});

// Correcciones (solo admin): un repartidor cargó mal un monto o una cuota de más.
const paymentPatchSchema = z.object({
  amount: pesosPositive().optional(),
  method: z.enum(['efectivo', 'transferencia', 'cheque', 'echeq', 'otro']).optional(),
  checkNumber: z.string().nullable().optional(),
  bank: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  // Día del cobro (YYYY-MM-DD): si cambia, el cobro pasa a ese día a las 12.
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

paymentsRouter.patch('/payments/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = paymentPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const p = parsed.data;
  if (p.date) {
    const { rows: cur } = await pool.query(`select created_at_ms from payments where id = $1`, [req.params.id]);
    const ms = cur[0] ? Number(cur[0].created_at_ms) : null;
    const curDay = ms === null ? null : new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    if (ms !== null && curDay !== p.date) {
      await pool.query(`update payments set created_at_ms = $2 where id = $1`, [req.params.id, Date.parse(`${p.date}T12:00:00-03:00`)]);
    }
  }
  const { rows } = await pool.query(
    `update payments set
       amount = coalesce($2, amount),
       method = coalesce($3, method),
       check_number = case when $3::text is null then check_number when $3 in ('cheque', 'echeq') then $4 else null end,
       bank = case when $3::text is null then bank when $3 = 'cheque' then $5 else null end,
       notes = case when $6::boolean then $7 else notes end
     where id = $1
     returning client_name as "clientName", amount, method`,
    [req.params.id, p.amount ?? null, p.method ?? null, p.checkNumber ?? null, p.bank ?? null, p.notes !== undefined, p.notes ?? null]
  );
  if (rows.length === 0) {
    res.status(404).json({ error: 'Cobro no encontrado.' });
    return;
  }
  collectionsChanged();
  await logActivity(req.user!, 'payment.update', `Corrigió un cobro de ${rows[0].clientName}: ahora es de ${Number(rows[0].amount)} (${rows[0].method})`);
  res.json({ ok: true });
});

// Borrar un cobro: el administrador y el cobrador cualquiera; vendedores y repartidores, solo los que cargaron ellos.
paymentsRouter.delete('/payments/:id', requireAuth, requireRole('admin', 'cobrador', 'vendedor', 'repartidor'), async (req, res) => {
  const anyPayment = req.user!.role === 'admin' || req.user!.role === 'cobrador';
  const { rows } = await pool.query(
    `delete from payments where id = $1 ${anyPayment ? '' : 'and courier_id = $2'}
     returning client_name as "clientName", courier_name as "courierName", amount`,
    anyPayment ? [req.params.id] : [req.params.id, req.user!.sub]
  );
  if (rows.length === 0) {
    res.status(anyPayment ? 404 : 403).json({ error: anyPayment ? 'Cobro no encontrado.' : 'Solo podés borrar los cobros que cargaste vos.' });
    return;
  }
  collectionsChanged();
  await logActivity(
    req.user!,
    'payment.delete',
    `Eliminó un cobro de ${Number(rows[0].amount)} de ${rows[0].clientName} (cargado por ${rows[0].courierName})`
  );
  res.json({ ok: true });
});
