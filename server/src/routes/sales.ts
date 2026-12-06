import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';
import { addDays, addMonths, collectionsChanged } from '../collections.js';
import { saleItemsJsonAgg as itemsJsonAgg, installmentsJsonAgg } from '../db/sqlFragments.js';
import { loadPromos } from './promos.js';
import { canUseClient } from './clients.js';

export const salesRouter = Router();

salesRouter.get('/sales', requireAuth, async (req, res) => {
  const ownOnly = req.user!.role !== 'admin';
  const { rows } = await pool.query(
    ownOnly
      ? `select s.id, s.client_id as "clientId", s.client_name as "clientName", s.courier_id as "courierId",
           s.courier_name as "courierName", s.amount, s.description, s.installments_total as "installmentsTotal",
           s.created_at_ms as "createdAt", ${itemsJsonAgg}, ${installmentsJsonAgg}
         from sales s left join sale_items i on i.sale_id = s.id
         where s.courier_id = $1 group by s.id order by s.created_at_ms desc limit 200`
      : `select s.id, s.client_id as "clientId", s.client_name as "clientName", s.courier_id as "courierId",
           s.courier_name as "courierName", s.amount, s.description, s.installments_total as "installmentsTotal",
           s.created_at_ms as "createdAt", ${itemsJsonAgg}, ${installmentsJsonAgg}
         from sales s left join sale_items i on i.sale_id = s.id
         group by s.id order by s.created_at_ms desc limit 300`,
    ownOnly ? [req.user!.sub] : []
  );
  res.json({
    sales: rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      createdAt: Number(r.createdAt),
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

interface SaleLine {
  code?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  promoId?: string;
  components?: { code: string; description: string; quantity: number }[];
}

const installmentsSchema = z.object({
  count: z.number().int().min(2).max(60),
  firstDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  frequency: z.enum(['semanal', 'mensual']).default('semanal'),
});

const saleSchema = z.object({
  clientId: z.string().optional(),
  clientName: z.string().min(1),
  courierId: z.string().min(1),
  courierName: z.string().min(1),
  description: z.string().optional(),
  items: z.array(itemSchema).min(1),
  installments: installmentsSchema.optional(),
});

// Divide `totalCents` en `count` partes lo más iguales posible (en centavos), sin perder
// ni un centavo por redondeo: el resto de la división se reparte entre las últimas cuotas.
function splitCents(totalCents: number, count: number): number[] {
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  return Array.from({ length: count }, (_, i) => base + (i >= count - remainder ? 1 : 0));
}


salesRouter.post('/sales', requireAuth, requireRole('admin', 'repartidor', 'vendedor'), async (req, res) => {
  const parsed = saleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const s = parsed.data;
  // Repartidores y vendedores solo le venden a sus clientes.
  if (s.clientId && !(await canUseClient(req.user!, s.clientId))) {
    res.status(403).json({ error: 'Ese cliente no está asignado a vos. Si lo atendés, pedile al administrador que te lo asigne.' });
    return;
  }
  // Repartidores y vendedores solo cargan ventas a su propio nombre, sin importar lo que mande el body.
  const courierId = req.user!.role !== 'admin' ? req.user!.sub : s.courierId;
  const courierName = req.user!.role !== 'admin' ? req.user!.name : s.courierName;

  const id = `sale-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = Date.now();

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
  const total = Math.round(items.reduce((sum, it) => sum + it.subtotal, 0) * 100) / 100;

  const installments = s.installments
    ? splitCents(Math.round(total * 100), s.installments.count).map((cents, i) => ({
        number: i + 1,
        amount: cents / 100,
        dueDate: s.installments!.frequency === 'mensual'
          ? addMonths(s.installments!.firstDueDate, i)
          : addDays(s.installments!.firstDueDate, i * 7),
      }))
    : null;

  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(
      `insert into sales (id, client_id, client_name, courier_id, courier_name, amount, description, installments_total, created_at_ms)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, s.clientId ?? null, s.clientName, courierId, courierName, total, s.description ?? null, installments?.length ?? null, createdAt]
    );
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      await client.query(
        `insert into sale_items (sale_id, code, description, quantity, unit_price, subtotal, position, promo_id, components)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, item.code ?? null, item.description, item.quantity, item.unitPrice, item.subtotal, i, item.promoId ?? null, item.components ? JSON.stringify(item.components) : null]
      );
      if (item.code) {
        await client.query(`update catalog_products set stock = stock - $2 where code = $1`, [item.code, item.quantity]);
      }
      // Una promo descuenta cada producto que la compone, tantas veces como promos se vendan.
      for (const c of item.components ?? []) {
        await client.query(`update catalog_products set stock = stock - $2 where code = $1`, [c.code, c.quantity * item.quantity]);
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
    `Cargó una venta de ${total} para ${s.clientName} (repartidor ${courierName})${installments ? ` en ${installments.length} cuotas` : ''}${
      promoIds.length ? ` con ${items.filter((it) => it.promoId).map((it) => `${it.quantity} x ${it.description}`).join(', ')}` : ''
    }`
  );
  res.json({ id, amount: total, createdAt });
});

salesRouter.delete('/sales/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows: items } = await client.query(
      `select code, quantity, components from sale_items where sale_id = $1 and (code is not null or components is not null)`,
      [req.params.id]
    );
    for (const item of items) {
      if (item.code) await client.query(`update catalog_products set stock = stock + $2 where code = $1`, [item.code, item.quantity]);
      for (const c of (item.components ?? []) as { code: string; quantity: number }[]) {
        await client.query(`update catalog_products set stock = stock + $2 where code = $1`, [c.code, c.quantity * item.quantity]);
      }
    }
    const del = await client.query(`delete from sales where id = $1`, [req.params.id]);
    if (del.rowCount === 0) {
      await client.query('rollback');
      res.status(404).json({ error: 'Venta no encontrada.' });
      return;
    }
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
