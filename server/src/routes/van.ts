import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';

// Camioneta de cada vendedor/repartidor (staff_van). El admin la carga desde el depósito (sale
// del stock del depósito), la descarga o da de baja muestras; el vendedor ve lo que lleva. Lo que
// se vende y está en su camioneta se descuenta de la camioneta, no del depósito (ver sales.ts).

export const vanRouter = Router();

const VAN_ROLES = ['repartidor', 'vendedor'];

// Resumen de todas las camionetas (solo admin).
vanRouter.get('/vans', requireAuth, requireRole('admin'), async (_req, res) => {
  const { rows } = await pool.query(
    `select st.id, st.name, st.role,
       coalesce(sum(v.quantity) filter (where v.quantity > 0), 0)::int as units,
       count(v.code) filter (where v.quantity > 0)::int as products,
       coalesce(sum(v.quantity * p.unit_price) filter (where v.quantity > 0), 0) as value
     from staff st
     left join staff_van v on v.staff_id = st.id
     left join catalog_products p on p.code = v.code
     where st.active and st.role = any($1::text[])
     group by st.id order by st.name`,
    [VAN_ROLES]
  );
  res.json({ vans: rows.map((r) => ({ ...r, value: Number(r.value) })) });
});

// Una camioneta: el admin cualquiera (?staffId=); vendedores y repartidores, la suya.
vanRouter.get('/van', requireAuth, async (req, res) => {
  const user = req.user!;
  const staffId = user.role === 'admin' ? String(req.query.staffId ?? '') : user.sub;
  if (!staffId) {
    res.status(400).json({ error: 'Elegí de quién es la camioneta.' });
    return;
  }
  const [{ rows: items }, { rows: movements }] = await Promise.all([
    pool.query(
      `select v.code, p.description, p.unit_price as "unitPrice", v.quantity
       from staff_van v join catalog_products p on p.code = v.code
       where v.staff_id = $1 and v.quantity <> 0 order by p.description`,
      [staffId]
    ),
    pool.query(
      `select id, code, description, quantity, kind, courier_id as "courierId", courier_name as "courierName",
         notes, staff_name as "staffName", created_at_ms as "createdAt"
       from van_movements where courier_id = $1 order by created_at_ms desc limit 150`,
      [staffId]
    ),
  ]);
  res.json({
    items: items.map((r) => ({ ...r, unitPrice: Number(r.unitPrice), quantity: Number(r.quantity) })),
    movements: movements.map((r) => ({ ...r, quantity: Number(r.quantity), createdAt: Number(r.createdAt) })),
  });
});

const moveSchema = z.object({
  code: z.string().min(1),
  quantity: z.number().int().positive(),
  kind: z.enum(['carga', 'devolucion', 'muestra']),
  // De quién es la camioneta (antes era opcional: había una sola).
  courierId: z.string().min(1),
  notes: z.string().optional(),
});

const KIND_LABEL = { carga: 'Cargó', devolucion: 'Devolvió al depósito', muestra: 'Dio de baja como muestra' } as const;

vanRouter.post('/van/move', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = moveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos: elegí el producto, la cantidad y de quién es la camioneta.' });
    return;
  }
  const m = parsed.data;

  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows: who } = await client.query(`select name, role, active from staff where id = $1`, [m.courierId]);
    if (!who[0] || !VAN_ROLES.includes(who[0].role) || (m.kind === 'carga' && !who[0].active)) {
      await client.query('rollback');
      res.status(400).json({ error: 'Las camionetas son de vendedores y repartidores activos.' });
      return;
    }
    const courierName: string = who[0].name;
    const { rows: prod } = await client.query(
      // Para cargar, el producto tiene que estar activo; devolver o dar de baja tiene que poder
      // hacerse aunque una importación del catálogo lo haya desactivado.
      `select description, stock from catalog_products where code = $1 ${m.kind === 'carga' ? 'and active = true' : ''} for update`,
      [m.code]
    );
    if (prod.length === 0) {
      await client.query('rollback');
      res.status(404).json({ error: 'Producto no encontrado.' });
      return;
    }
    const description: string = prod[0].description;

    if (m.kind === 'carga') {
      await client.query(`update catalog_products set stock = stock - $2, updated_at = now() where code = $1`, [m.code, m.quantity]);
      await client.query(
        `insert into staff_van (staff_id, code, quantity) values ($1, $2, $3)
         on conflict (staff_id, code) do update set quantity = staff_van.quantity + excluded.quantity`,
        [m.courierId, m.code, m.quantity]
      );
    } else {
      const { rows } = await client.query(
        `update staff_van set quantity = quantity - $3 where staff_id = $1 and code = $2 and quantity >= $3 returning quantity`,
        [m.courierId, m.code, m.quantity]
      );
      if (rows.length === 0) {
        await client.query('rollback');
        res.status(400).json({ error: `No hay esa cantidad en la camioneta de ${courierName}.` });
        return;
      }
      if (m.kind === 'devolucion') {
        await client.query(`update catalog_products set stock = stock + $2, updated_at = now() where code = $1`, [m.code, m.quantity]);
      }
    }
    await logVanMovement(client, { code: m.code, description, quantity: m.quantity, kind: m.kind, courierId: m.courierId, courierName, notes: m.notes, staffId: req.user!.sub, staffName: req.user!.name });
    await client.query('commit');
    await logActivity(req.user!, 'van.move', `${KIND_LABEL[m.kind]} ${m.quantity} u. de ${description} (camioneta de ${courierName})`);
    res.json({ ok: true });
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
});

export async function logVanMovement(
  client: Pick<PoolClient, 'query'>,
  m: { code: string; description: string; quantity: number; kind: 'carga' | 'devolucion' | 'muestra' | 'venta' | 'anulacion'; courierId: string; courierName: string; notes?: string | null; staffId: string; staffName: string }
) {
  await client.query(
    `insert into van_movements (code, description, quantity, kind, courier_id, courier_name, notes, staff_id, staff_name, created_at_ms)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [m.code, m.description, m.quantity, m.kind, m.courierId, m.courierName, m.notes?.trim() || null, m.staffId, m.staffName, Date.now()]
  );
}

/**
 * Descuenta de la camioneta de `courierId` hasta `quantity` unidades de `code` (lo que haya) y
 * devuelve cuántas salieron de ahí; el resto lo descuenta quien llama del depósito.
 */
export async function takeFromVan(client: Pick<PoolClient, 'query'>, courierId: string, code: string, quantity: number): Promise<number> {
  const { rows } = await client.query(`select quantity from staff_van where staff_id = $1 and code = $2 for update`, [courierId, code]);
  const have = Math.max(0, Number(rows[0]?.quantity ?? 0));
  const take = Math.min(have, quantity);
  if (take > 0) await client.query(`update staff_van set quantity = quantity - $3 where staff_id = $1 and code = $2`, [courierId, code, take]);
  return take;
}

/** Devuelve a la camioneta lo que había salido de ella (al anular una venta). */
export async function returnToVan(client: Pick<PoolClient, 'query'>, courierId: string, code: string, quantity: number) {
  if (quantity <= 0) return;
  await client.query(
    `insert into staff_van (staff_id, code, quantity) values ($1, $2, $3)
     on conflict (staff_id, code) do update set quantity = staff_van.quantity + excluded.quantity`,
    [courierId, code, quantity]
  );
}
