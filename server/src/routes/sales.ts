import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';
import { addDays, addMonths, collectionsChanged } from '../collections.js';
import { ensureAllocations } from '../allocation.js';
import { saleItemsJsonAgg as itemsJsonAgg, installmentsJsonAgg } from '../db/sqlFragments.js';
import { loadPromos } from './promos.js';
import { canUseClient } from './clients.js';
import { logVanMovement, returnToVan, takeFromVan } from './van.js';

export const salesRouter = Router();

const SALE_COLUMNS = `s.id, s.client_id as "clientId", s.client_name as "clientName", s.courier_id as "courierId",
  s.courier_name as "courierName", s.amount, s.description, s.installments_total as "installmentsTotal",
  s.created_at_ms as "createdAt", s.delivery_status as "deliveryStatus", s.delivered_at_ms as "deliveredAt",
  s.delivered_by_name as "deliveredByName"`;

salesRouter.get('/sales', requireAuth, async (req, res) => {
  await ensureAllocations();
  const ownOnly = req.user!.role !== 'admin';
  const { rows } = await pool.query(
    ownOnly
      ? `select ${SALE_COLUMNS}, ${itemsJsonAgg}, ${installmentsJsonAgg}
         from sales s left join sale_items i on i.sale_id = s.id
         where s.courier_id = $1 group by s.id order by s.created_at_ms desc limit 200`
      : `select ${SALE_COLUMNS}, ${itemsJsonAgg}, ${installmentsJsonAgg}
         from sales s left join sale_items i on i.sale_id = s.id
         group by s.id order by s.created_at_ms desc limit 300`,
    ownOnly ? [req.user!.sub] : []
  );
  res.json({
    sales: rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      createdAt: Number(r.createdAt),
      deliveredAt: r.deliveredAt === null ? undefined : Number(r.deliveredAt),
      installmentsTotal: r.installmentsTotal === null ? undefined : Number(r.installmentsTotal),
    })),
  });
});

const itemSchema = z.object({
  code: z.string().optional(),
  description: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  // Si es una promo, el precio y los productos salen de la promo (no de lo que mande el navegador).
  promoId: z.string().optional(),
});

interface Component {
  code: string;
  description: string;
  quantity: number;
  /** Cuántas unidades (en total, para todas las promos del renglón) salieron de la camioneta. */
  fromVan?: number;
}

interface SaleLine {
  code?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  promoId?: string;
  components?: Component[];
  fromVan?: number;
}

const installmentsSchema = z.object({
  count: z.number().int().min(2).max(60),
  firstDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  frequency: z.enum(['semanal', 'quincenal', 'mensual']).default('semanal'),
});

// Cobro en el momento (venta de contado): efectivo, transferencia, cheque o echeq.
const paymentSchema = z.object({
  method: z.enum(['efectivo', 'transferencia', 'cheque', 'echeq', 'otro']),
  amount: z.number().positive(),
  checkNumber: z.string().trim().max(40).optional(),
  bank: z.string().trim().max(60).optional(),
  checkDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const saleSchema = z.object({
  clientId: z.string().optional(),
  clientName: z.string().min(1),
  courierId: z.string().min(1),
  courierName: z.string().min(1),
  description: z.string().optional(),
  items: z.array(itemSchema).min(1),
  installments: installmentsSchema.optional(),
  // true = el cliente ya se lo llevó (no pasa por Transporte).
  delivered: z.boolean().optional(),
  payment: paymentSchema.optional(),
  // Solo el admin, desde la cuenta corriente: cargar una deuda sin mover stock ni pasar por Transporte,
  // con la fecha que corresponda.
  noStock: z.boolean().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// Divide `totalCents` en `count` partes lo más iguales posible (en centavos), sin perder
// ni un centavo por redondeo: el resto de la división se reparte entre las últimas cuotas.
function splitCents(totalCents: number, count: number): number[] {
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  return Array.from({ length: count }, (_, i) => base + (i >= count - remainder ? 1 : 0));
}

function dueDateFor(firstDueDate: string, frequency: 'semanal' | 'quincenal' | 'mensual', i: number): string {
  if (frequency === 'mensual') return addMonths(firstDueDate, i);
  return addDays(firstDueDate, i * (frequency === 'quincenal' ? 14 : 7));
}

salesRouter.post('/sales', requireAuth, requireRole('admin', 'repartidor', 'vendedor'), async (req, res) => {
  const parsed = saleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const s = parsed.data;
  if ((s.noStock || s.date) && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Solo el administrador carga ventas sin mover stock.' });
    return;
  }
  // Repartidores y vendedores solo le venden a sus clientes.
  if (s.clientId && !(await canUseClient(req.user!, s.clientId))) {
    res.status(403).json({ error: 'Ese cliente no está asignado a vos. Si lo atendés, pedile al administrador que te lo asigne.' });
    return;
  }
  // Repartidores y vendedores solo cargan ventas a su propio nombre, sin importar lo que mande el body.
  const courierId = req.user!.role !== 'admin' ? req.user!.sub : s.courierId;
  const courierName = req.user!.role !== 'admin' ? req.user!.name : s.courierName;

  const id = `sale-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = s.date ? Date.parse(`${s.date}T12:00:00-03:00`) : Date.now();

  // Promos: tienen que existir, estar vigentes y ser visibles para quien vende.
  const promoIds = [...new Set(s.items.map((it) => it.promoId).filter((x): x is string => !!x))];
  const promos = new Map((promoIds.length ? await loadPromos(req.user!, promoIds) : []).map((p) => [p.id, p]));
  for (const pid of promoIds) {
    const p = promos.get(pid);
    if (!p) {
      res.status(400).json({ error: 'Una de las promos ya no existe o no está disponible para vos.' });
      return;
    }
    if (!p.usable) {
      res.status(400).json({ error: `La promo "${p.name}" no se puede vender: está pausada, venció o algún producto salió del catálogo.` });
      return;
    }
  }
  const items: SaleLine[] = s.items.map((it) => {
    const p = it.promoId ? promos.get(it.promoId) : undefined;
    if (!p) return { ...it, promoId: undefined, subtotal: Math.round(it.quantity * it.unitPrice * 100) / 100 };
    return {
      description: `Promo ${p.name}`,
      quantity: it.quantity,
      unitPrice: p.price,
      subtotal: Math.round(it.quantity * p.price * 100) / 100,
      promoId: p.id,
      components: p.items.map((c) => ({ code: c.code, description: c.description, quantity: c.quantity })),
    };
  });
  // Si escribieron el código a mano sin elegir el producto de la lista, lo reconocemos igual:
  // (en una carga sin stock no hace falta: no se descuenta nada)
  // así descuenta de la camioneta (o del depósito) como cualquier producto del catálogo.
  const typed = items.filter((it) => !it.code && !it.components && it.description.trim());
  if (typed.length && !s.noStock) {
    const { rows } = await pool.query(
      `select code, description from catalog_products where active = true and lower(code) = any($1::text[])`,
      [typed.map((it) => it.description.trim().toLowerCase())]
    );
    const byCode = new Map(rows.map((r) => [String(r.code).toLowerCase(), r as { code: string; description: string }]));
    for (const it of typed) {
      const p = byCode.get(it.description.trim().toLowerCase());
      if (p) {
        it.code = p.code;
        it.description = p.description;
      }
    }
  }
  const total = Math.round(items.reduce((sum, it) => sum + it.subtotal, 0) * 100) / 100;

  if (s.payment && s.installments) {
    res.status(400).json({ error: 'Una venta en cuotas no se cobra en el momento: registrá el cobro desde Cobros.' });
    return;
  }
  if (s.payment && s.payment.amount > total + 0.5) {
    res.status(400).json({ error: 'El cobro no puede ser mayor que el total de la venta.' });
    return;
  }
  if (s.payment && (s.payment.method === 'cheque' || s.payment.method === 'echeq') && !s.payment.checkDueDate) {
    res.status(400).json({ error: 'Poné la fecha de cobro del cheque.' });
    return;
  }

  const installments = s.installments
    ? splitCents(Math.round(total * 100), s.installments.count).map((cents, i) => ({
        number: i + 1,
        amount: cents / 100,
        dueDate: dueDateFor(s.installments!.firstDueDate, s.installments!.frequency, i),
      }))
    : null;

  let deliveryStatus: 'a_entregar' | 'entregada';
  const client = await pool.connect();
  try {
    await client.query('begin');
    // Lo que el vendedor lleva en su camioneta se descuenta de ahí; el resto, del depósito.
    let allFromVan = items.length > 0;
    for (const item of s.noStock ? [] : items) {
      if (item.code) {
        item.fromVan = await takeFromVan(client, courierId, item.code, item.quantity);
        if (item.fromVan < item.quantity) allFromVan = false;
      } else if (item.components) {
        for (const c of item.components) {
          c.fromVan = await takeFromVan(client, courierId, c.code, c.quantity * item.quantity);
          if (c.fromVan < c.quantity * item.quantity) allFromVan = false;
        }
      } else allFromVan = false;
    }
    deliveryStatus = s.noStock || s.delivered || allFromVan ? 'entregada' : 'a_entregar';

    await client.query(
      `insert into sales (id, client_id, client_name, courier_id, courier_name, amount, description, installments_total, created_at_ms,
         delivery_status, delivered_at_ms, delivered_by_name)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        id, s.clientId ?? null, s.clientName, courierId, courierName, total, s.description ?? null, installments?.length ?? null, createdAt,
        deliveryStatus, deliveryStatus === 'entregada' ? createdAt : null, deliveryStatus === 'entregada' ? courierName : null,
      ]
    );
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      await client.query(
        `insert into sale_items (sale_id, code, description, quantity, unit_price, subtotal, position, promo_id, components, from_van, no_stock)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, item.code ?? null, item.description, item.quantity, item.unitPrice, item.subtotal, i, item.promoId ?? null,
          item.components ? JSON.stringify(item.components) : null, item.fromVan ?? 0, !!s.noStock]
      );
      if (s.noStock) continue;
      const lines = item.code
        ? [{ code: item.code, description: item.description, units: item.quantity, fromVan: item.fromVan ?? 0 }]
        : (item.components ?? []).map((c) => ({ code: c.code, description: c.description, units: c.quantity * item.quantity, fromVan: c.fromVan ?? 0 }));
      for (const l of lines) {
        if (l.units - l.fromVan > 0) await client.query(`update catalog_products set stock = stock - $2 where code = $1`, [l.code, l.units - l.fromVan]);
        if (l.fromVan > 0) {
          await logVanMovement(client, { code: l.code, description: l.description, quantity: l.fromVan, kind: 'venta', courierId, courierName, notes: `Venta a ${s.clientName}`, staffId: req.user!.sub, staffName: req.user!.name });
        }
      }
    }
    // Un cliente sin asignar queda asignado a quien le hizo la primera venta (si es repartidor o vendedor).
    if (s.clientId) {
      await client.query(
        `update clients set seller_id = $2 where id = $1 and seller_id is null
           and exists (select 1 from staff where id = $2 and role in ('repartidor', 'vendedor'))`,
        [s.clientId, courierId]
      );
    }
    if (installments) {
      for (const inst of installments) {
        await client.query(
          `insert into sale_installments (id, sale_id, number, amount, due_date) values ($1,$2,$3,$4,$5)`,
          [`${id}-c${inst.number}`, id, inst.number, inst.amount, inst.dueDate]
        );
      }
    }
    if (s.payment) {
      const p = s.payment;
      await client.query(
        `insert into payments (id, client_id, client_name, courier_id, courier_name, amount, method, check_number, bank, check_due_date, notes, sale_id, created_at_ms)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [`pay-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, s.clientId ?? null, s.clientName, courierId, courierName, p.amount, p.method,
          p.checkNumber || null, p.bank || null, p.checkDueDate ?? null, 'Cobrado al hacer la venta', id, createdAt]
      );
    }
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
  collectionsChanged();
  await logActivity(
    req.user!,
    'sale.create',
    `Cargó una venta de ${total} para ${s.clientName} (repartidor ${courierName})${installments ? ` en ${installments.length} cuotas ${s.installments!.frequency === 'semanal' ? 'semanales' : s.installments!.frequency === 'quincenal' ? 'quincenales' : 'mensuales'}` : ''}${
      promoIds.length ? ` con ${items.filter((it) => it.promoId).map((it) => `${it.quantity} x ${it.description}`).join(', ')}` : ''
    }${s.payment ? `, cobrada en el momento (${s.payment.method})` : ''}${deliveryStatus === 'a_entregar' ? ' — a entregar' : ''}${s.noStock ? ' — cargada desde la cuenta corriente, sin mover stock' : ''}`
  );
  res.json({ id, amount: total, createdAt, deliveryStatus });
});

salesRouter.delete('/sales/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows: sale } = await client.query(`select courier_id, courier_name, client_name from sales where id = $1`, [req.params.id]);
    if (!sale[0]) {
      await client.query('rollback');
      res.status(404).json({ error: 'Venta no encontrada.' });
      return;
    }
    const { courier_id: courierId, courier_name: courierName } = sale[0];
    const { rows: items } = await client.query(
      `select code, description, quantity, components, from_van from sale_items
       where sale_id = $1 and not no_stock and (code is not null or components is not null)`,
      [req.params.id]
    );
    // Lo que había salido de la camioneta vuelve a la camioneta; el resto, al depósito.
    for (const item of items) {
      const lines = item.code
        ? [{ code: item.code as string, description: item.description as string, units: Number(item.quantity), fromVan: Number(item.from_van ?? 0) }]
        : ((item.components ?? []) as Component[]).map((c) => ({ code: c.code, description: c.description, units: c.quantity * Number(item.quantity), fromVan: c.fromVan ?? 0 }));
      for (const l of lines) {
        if (l.units - l.fromVan > 0) await client.query(`update catalog_products set stock = stock + $2 where code = $1`, [l.code, l.units - l.fromVan]);
        if (l.fromVan > 0) {
          await returnToVan(client, courierId, l.code, l.fromVan);
          await logVanMovement(client, { code: l.code, description: l.description, quantity: l.fromVan, kind: 'anulacion', courierId, courierName, notes: `Venta anulada (${sale[0].client_name})`, staffId: req.user!.sub, staffName: req.user!.name });
        }
      }
    }
    await client.query(`delete from sales where id = $1`, [req.params.id]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
  collectionsChanged();
  await logActivity(req.user!, 'sale.delete', `Eliminó una venta cargada`);
  res.json({ ok: true });
});

// ─── Corregir una venta desde la cuenta corriente (solo admin) ─────────────────
// Productos, precios, fecha y cuotas, a gusto. No mueve stock: es para dejar la cuenta como
// corresponde. Un renglón que queda igual conserva lo que descontó (si se anula la venta, lo
// devuelve); uno nuevo o cambiado queda marcado como "sin stock".

/** Reemplaza las cuotas de una venta (conserva el id de cada número de cuota). Devuelve cuántas quedaron. */
/**
 * Guarda las cuotas de una venta respetando cuál es cuál: cada cuota que ya existía
 * (por su id) conserva su id aunque cambie de número, así los cobros hechos a esa cuota
 * siguen en esa cuota. Las que no vienen se borran (sus cobros pasan a ser generales).
 * Sin ids (pantalla vieja) se identifican por posición, como antes.
 */
async function writeInstallments(client: PoolClient, saleId: string, installments: { id?: string; amount: number; dueDate: string }[]): Promise<number> {
  const { rows: oldInst } = await client.query(`select id, number from sale_installments where sale_id = $1`, [saleId]);
  const oldIds = new Set<string>(oldInst.map((r) => String(r.id)));
  const byNumber = new Map<number, string>(oldInst.map((r) => [Number(r.number), String(r.id)]));
  const withIds = installments.some((i) => i.id);
  const ids = installments.map((inst, k) =>
    withIds ? (inst.id && oldIds.has(inst.id) ? inst.id : null) : byNumber.get(k + 1) ?? null
  );
  const keep = new Set(ids.filter((x): x is string => !!x));
  const drop = [...oldIds].filter((id) => !keep.has(id));
  if (drop.length) await client.query(`delete from sale_installments where id = any($1::text[])`, [drop]);
  // Números provisorios negativos para poder renumerar sin chocar con unique (sale_id, number).
  if (keep.size) await client.query(`update sale_installments set number = -number - 100000 where id = any($1::text[])`, [[...keep]]);
  const used = new Set(keep);
  for (let k = 0; k < installments.length; k++) {
    const inst = installments[k];
    const id = ids[k];
    if (id) {
      await client.query(`update sale_installments set number = $2, amount = $3, due_date = $4 where id = $1`, [id, k + 1, inst.amount, inst.dueDate]);
    } else {
      let newId = `${saleId}-c${k + 1}`;
      if (used.has(newId)) newId = `${newId}-${Date.now().toString(36)}${k}`;
      used.add(newId);
      await client.query(
        `insert into sale_installments (id, sale_id, number, amount, due_date) values ($1,$2,$3,$4,$5)`,
        [newId, saleId, k + 1, inst.amount, inst.dueDate]
      );
    }
  }
  return installments.length;
}

const saleEditSchema = z.object({
  description: z.string().trim().max(300).nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  items: z.array(z.object({
    code: z.string().trim().max(60).nullable().optional(),
    description: z.string().trim().min(1).max(300),
    quantity: z.number().int().positive(),
    unitPrice: z.number().nonnegative(),
  })),
  // Solo cuando no hay productos (una deuda cargada como monto).
  amount: z.number().nonnegative().optional(),
  // Vacío = sin cuotas.
  installments: z.array(z.object({
    id: z.string().max(120).optional(),
    amount: z.number().positive(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).max(120),
});

salesRouter.patch('/sales/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = saleEditSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos: revisá cantidades, precios y fechas.' });
    return;
  }
  const e = parsed.data;
  const total = e.items.length
    ? Math.round(e.items.reduce((sum, it) => sum + it.quantity * it.unitPrice, 0) * 100) / 100
    : Math.round((e.amount ?? 0) * 100) / 100;
  if (total <= 0) {
    res.status(400).json({ error: 'La venta tiene que tener un total mayor a cero. Si no corresponde, eliminala.' });
    return;
  }
  const instTotal = Math.round(e.installments.reduce((sum, i) => sum + i.amount, 0) * 100) / 100;
  if (e.installments.length && Math.abs(instTotal - total) > 1) {
    res.status(400).json({ error: `Las cuotas suman ${instTotal} y la venta ${total}: tienen que dar lo mismo.` });
    return;
  }

  const client = await pool.connect();
  let clientName: string;
  try {
    await client.query('begin');
    const { rows: sale } = await client.query(`select client_name, created_at_ms from sales where id = $1 for update`, [req.params.id]);
    if (!sale[0]) {
      await client.query('rollback');
      res.status(404).json({ error: 'Venta no encontrada.' });
      return;
    }
    clientName = sale[0].client_name;
    const { rows: old } = await client.query(
      `select code, description, quantity, promo_id, components, from_van, no_stock from sale_items where sale_id = $1 order by position`,
      [req.params.id]
    );
    const used = new Set<number>();
    // Si cambió el día, la venta pasa a ese día (a las 12); si no, conserva su hora.
    const oldMs = Number(sale[0].created_at_ms);
    const createdAt = new Date(oldMs).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }) === e.date
      ? oldMs
      : Date.parse(`${e.date}T12:00:00-03:00`);

    await client.query(`delete from sale_items where sale_id = $1`, [req.params.id]);
    for (let i = 0; i < e.items.length; i++) {
      const it = e.items[i];
      const code = it.code?.trim() || null;
      // ¿Es el mismo renglón que ya estaba? (mismo producto o promo y misma cantidad)
      const k = old.findIndex((o, idx) => !used.has(idx) && Number(o.quantity) === it.quantity &&
        ((code && o.code === code) || (!code && !o.code && o.description === it.description)));
      const prev = k >= 0 ? old[k] : null;
      if (k >= 0) used.add(k);
      await client.query(
        `insert into sale_items (sale_id, code, description, quantity, unit_price, subtotal, position, promo_id, components, from_van, no_stock)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [req.params.id, code, it.description, it.quantity, it.unitPrice, Math.round(it.quantity * it.unitPrice * 100) / 100, i,
          prev?.promo_id ?? null, prev?.components ? JSON.stringify(prev.components) : null, prev ? Number(prev.from_van ?? 0) : 0,
          prev ? !!prev.no_stock : true]
      );
    }

    const n = await writeInstallments(client, req.params.id, e.installments);
    await client.query(
      `update sales set amount = $2, description = $3, installments_total = $4, created_at_ms = $5 where id = $1`,
      [req.params.id, total, e.description || null, n || null, createdAt]
    );
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  collectionsChanged();
  await logActivity(req.user!, 'sale.update',
    `Corrigió una venta de ${clientName} desde la cuenta corriente: ahora es de ${total}${e.installments.length ? ` en ${e.installments.length} cuotas` : ' sin cuotas'} (sin mover stock)`);
  res.json({ ok: true, amount: total });
});

// ─── Cuotas: cambiarlas o correr los vencimientos (admin y cobrador) ───────────
// Para acomodar el plan de pago de un cliente (otra cantidad de cuotas, otros montos u otras
// fechas) sin tocar los productos ni el total de la venta.

const installmentsEditSchema = z.object({
  installments: z.array(z.object({
    id: z.string().max(120).optional(),
    amount: z.number().positive(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).max(120),
});

salesRouter.patch('/sales/:id/installments', requireAuth, requireRole('admin', 'cobrador'), async (req, res) => {
  const parsed = installmentsEditSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos: cada cuota necesita monto y fecha.' });
    return;
  }
  const list = parsed.data.installments;
  const client = await pool.connect();
  let sale: { client_name: string; amount: string };
  try {
    await client.query('begin');
    const { rows } = await client.query(`select client_name, amount from sales where id = $1 for update`, [req.params.id]);
    if (!rows[0]) {
      await client.query('rollback');
      res.status(404).json({ error: 'Venta no encontrada.' });
      return;
    }
    sale = rows[0];
    const total = Number(sale.amount);
    const instTotal = Math.round(list.reduce((s, i) => s + i.amount, 0) * 100) / 100;
    if (list.length && Math.abs(instTotal - total) > 1) {
      await client.query('rollback');
      res.status(400).json({ error: `Las cuotas suman ${instTotal} y la venta ${total}: tienen que dar lo mismo.` });
      return;
    }
    const n = await writeInstallments(client, req.params.id, list);
    await client.query(`update sales set installments_total = $2 where id = $1`, [req.params.id, n || null]);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  collectionsChanged();
  await logActivity(req.user!, 'sale.installments',
    `Cambió las cuotas de una venta de ${sale.client_name}: ${list.length ? `${list.length} cuotas, la primera el ${list[0].dueDate}` : 'sin cuotas'}`);
  res.json({ ok: true });
});

// Correr los vencimientos: la cuota sin pagar más vieja del cliente pasa a la fecha elegida y
// todas las otras sin pagar se corren lo mismo (mantienen la distancia entre ellas). Las pagadas
// no se tocan.
const rescheduleSchema = z.object({ firstDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

salesRouter.post('/clients/:id/reschedule', requireAuth, requireRole('admin', 'cobrador'), async (req, res) => {
  const parsed = rescheduleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Elegí la fecha de la próxima cuota.' });
    return;
  }
  await ensureAllocations();
  const { rows: open } = await pool.query(
    `select si.id, si.due_date::text as "dueDate"
     from sale_installments si join sales s on s.id = si.sale_id
     where s.client_id = $1 and si.due_date is not null
       and si.amount - coalesce((select sum(ip.amount) from installment_payments ip where ip.installment_id = si.id), 0) > 0.005
     order by si.due_date`,
    [req.params.id]
  );
  if (open.length === 0) {
    res.status(400).json({ error: 'Este cliente no tiene cuotas sin pagar para correr.' });
    return;
  }
  const shift = Math.round((Date.parse(`${parsed.data.firstDueDate}T00:00:00Z`) - Date.parse(`${open[0].dueDate}T00:00:00Z`)) / 86400000);
  if (shift !== 0) {
    await pool.query(`update sale_installments set due_date = due_date + $2::int where id = any($1::text[])`, [open.map((r) => r.id), shift]);
  }
  collectionsChanged();
  const { rows: c } = await pool.query(`select name from clients where id = $1`, [req.params.id]);
  await logActivity(req.user!, 'client.reschedule',
    `Corrió ${open.length} cuotas sin pagar de ${c[0]?.name ?? 'un cliente'} ${Math.abs(shift)} días ${shift >= 0 ? 'para adelante' : 'para atrás'} (la próxima vence el ${parsed.data.firstDueDate})`);
  res.json({ ok: true, moved: open.length, days: shift });
});

// ─── Entregas (Transporte) ───────────────────────────────────────────────────────
// Ventas que todavía no se entregaron: el transporte las ve con dirección, teléfono, zona y
// días de atraso, y las marca entregadas. Si el transporte tiene zonas, ve solo las de sus zonas.

salesRouter.get('/deliveries', requireAuth, requireRole('admin', 'transporte'), async (req, res) => {
  const status = req.query.status === 'entregada' ? 'entregada' : 'a_entregar';
  const params: unknown[] = [status];
  let zoneFilter = '';
  if (req.user!.role === 'transporte') {
    const { rows: z } = await pool.query(`select zone_id from staff_zones where staff_id = $1`, [req.user!.sub]);
    if (z.length) {
      params.push(z.map((r) => r.zone_id));
      zoneFilter = `and (c.zone_id = any($${params.length}::text[]) or c.zone_id is null)`;
    }
  }
  const { rows } = await pool.query(
    `select ${SALE_COLUMNS}, s.delivery_notes as "deliveryNotes",
       c.address, c.city, c.phone, c.zone_id as "zoneId", z.name as "zoneName", ${itemsJsonAgg}
     from sales s
     left join sale_items i on i.sale_id = s.id
     left join clients c on c.id = s.client_id
     left join zones z on z.id = c.zone_id
     where s.delivery_status = $1 ${zoneFilter}
     group by s.id, c.address, c.phone, c.zone_id, z.name
     order by ${status === 'a_entregar' ? 's.created_at_ms asc' : 's.delivered_at_ms desc nulls last'}
     limit ${status === 'a_entregar' ? 500 : 150}`,
    params
  );
  res.json({
    deliveries: rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      createdAt: Number(r.createdAt),
      deliveredAt: r.deliveredAt === null ? undefined : Number(r.deliveredAt),
      installmentsTotal: r.installmentsTotal === null ? undefined : Number(r.installmentsTotal),
    })),
  });
});

salesRouter.patch('/deliveries/:id', requireAuth, requireRole('admin', 'transporte'), async (req, res) => {
  const parsed = z.object({ status: z.enum(['a_entregar', 'entregada']), notes: z.string().trim().max(300).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const { status, notes } = parsed.data;
  const done = status === 'entregada';
  const { rows } = await pool.query(
    `update sales set delivery_status = $2, delivered_at_ms = $3, delivered_by_name = $4,
       delivery_notes = coalesce($5, delivery_notes)
     where id = $1 returning client_name`,
    [req.params.id, status, done ? Date.now() : null, done ? req.user!.name : null, notes || null]
  );
  if (!rows[0]) {
    res.status(404).json({ error: 'Venta no encontrada.' });
    return;
  }
  await logActivity(req.user!, 'sale.delivery', `${done ? 'Entregó' : 'Volvió a poner a entregar'} la venta de ${rows[0].client_name}${notes ? ` (${notes})` : ''}`);
  res.json({ ok: true });
});
