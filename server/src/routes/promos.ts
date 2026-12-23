import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pesosPositive } from '../money.js';
import { requireAuth, requireRole, type AuthClaims } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';
import { arToday } from '../collections.js';

// Promos: combos de productos del catálogo con un precio especial. El admin las arma para todos
// los vendedores o para uno en particular; vendedores y repartidores arman las suyas, con un
// descuento máximo que fija el admin. Al vender una promo se descuenta el stock de cada producto
// (ver routes/sales.ts).

export const promosRouter = Router();

const round2 = (n: number) => Math.round(n * 100) / 100;

async function sellerMaxDiscount(db: Pick<PoolClient, 'query'> = pool): Promise<number> {
  const { rows } = await db.query(`select seller_max_discount from promo_settings where id = 1`);
  return Number(rows[0]?.seller_max_discount ?? 10);
}

interface PromoRow {
  id: string;
  name: string;
  description: string | null;
  price: string;
  owner_id: string | null;
  owner_name: string | null;
  created_by: string;
  created_by_name: string;
  active: boolean;
  valid_until: string | null;
  created_at_ms: string;
  updated_at_ms: string;
  sold: string;
  items: { code: string; quantity: number; description: string | null; unitPrice: string | null; stock: number | null; costPrice: string | null; ivaRate: string | null; active: boolean | null }[];
}

/** Arma la respuesta de una promo: precio normal, descuento, disponibilidad y (solo admin) costo y ganancia. */
function toPromo(r: PromoRow, user: AuthClaims, today: string) {
  const isAdmin = user.role === 'admin';
  const price = Number(r.price);
  let normal = 0;
  let cost = 0;
  let costKnown = true;
  let available = Infinity;
  const items = r.items.map((i) => {
    const unit = Number(i.unitPrice ?? 0);
    normal += unit * i.quantity;
    if (i.costPrice === null) costKnown = false;
    else cost += Number(i.costPrice) * (1 + Number(i.ivaRate ?? 21) / 100) * i.quantity;
    available = Math.min(available, i.active ? Math.floor(Number(i.stock ?? 0) / i.quantity) : 0);
    return { code: i.code, description: i.description ?? i.code, quantity: i.quantity, unitPrice: unit, stock: Number(i.stock ?? 0), active: !!i.active };
  });
  normal = round2(normal);
  const expired = !!r.valid_until && r.valid_until < today;
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    price,
    normalPrice: normal,
    discountPct: normal > 0 ? round2(((normal - price) / normal) * 100) : 0,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    active: r.active,
    validUntil: r.valid_until,
    expired,
    // Se puede vender si está activa, no venció y todos sus productos siguen en el catálogo.
    usable: r.active && !expired && items.every((i) => i.active),
    available: Number.isFinite(available) ? Math.max(0, available) : 0,
    sold: Number(r.sold),
    canEdit: isAdmin || r.created_by === user.sub,
    items,
    ...(isAdmin && costKnown ? { cost: round2(cost), profit: round2(price - cost) } : {}),
    createdAt: Number(r.created_at_ms),
    updatedAt: Number(r.updated_at_ms),
  };
}

const PROMO_SELECT = `
  select p.id, p.name, p.description, p.price, p.owner_id, p.owner_name, p.created_by, p.created_by_name,
    p.active, to_char(p.valid_until, 'YYYY-MM-DD') as valid_until, p.created_at_ms, p.updated_at_ms,
    (select coalesce(sum(si.quantity), 0) from sale_items si where si.promo_id = p.id) as sold,
    coalesce(json_agg(json_build_object(
      'code', i.code, 'quantity', i.quantity, 'description', c.description, 'unitPrice', c.unit_price,
      'stock', c.stock, 'costPrice', c.cost_price, 'ivaRate', c.iva_rate, 'active', c.active
    ) order by i.position) filter (where i.code is not null), '[]'::json) as items
  from promos p
  left join promo_items i on i.promo_id = p.id
  left join catalog_products c on c.code = i.code`;

/** Promos que un usuario puede ver: el admin todas; el resto, las de todos y las propias. */
export async function loadPromos(user: AuthClaims, ids?: string[], db: Pick<PoolClient, 'query'> = pool) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (user.role !== 'admin') {
    params.push(user.sub);
    where.push(`(p.owner_id is null or p.owner_id = $${params.length})`);
  }
  if (ids) {
    params.push(ids);
    where.push(`p.id = any($${params.length}::text[])`);
  }
  const { rows } = await db.query(
    `${PROMO_SELECT} ${where.length ? `where ${where.join(' and ')}` : ''}
     group by p.id order by p.active desc, p.created_at_ms desc`,
    params
  );
  const today = arToday();
  return (rows as PromoRow[]).map((r) => toPromo(r, user, today));
}

promosRouter.get('/promos', requireAuth, async (req, res) => {
  const [promos, maxDiscount] = await Promise.all([loadPromos(req.user!), sellerMaxDiscount()]);
  res.json({ promos, sellerMaxDiscount: maxDiscount });
});

const itemsSchema = z
  .array(z.object({ code: z.string().trim().min(1).max(60), quantity: z.number().int().min(1).max(999) }))
  .min(1)
  .max(20);

const promoSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).nullable().optional(),
  price: pesosPositive(1_000_000_000),
  items: itemsSchema,
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  // Solo el admin: null = para todos los vendedores; un id = solo para esa persona.
  ownerId: z.string().nullable().optional(),
  active: z.boolean().optional(),
});
const patchSchema = promoSchema.partial();

/** Junta códigos repetidos sumando las cantidades. */
function mergeItems(items: { code: string; quantity: number }[]) {
  const m = new Map<string, number>();
  for (const i of items) m.set(i.code, (m.get(i.code) ?? 0) + i.quantity);
  return [...m.entries()].map(([code, quantity]) => ({ code, quantity }));
}

/** Valida productos y precio. Devuelve un mensaje de error o null. */
async function checkPromo(db: Pick<PoolClient, 'query'>, user: AuthClaims, items: { code: string; quantity: number }[], price: number): Promise<string | null> {
  const { rows } = await db.query(`select code, unit_price from catalog_products where code = any($1::text[]) and active`, [items.map((i) => i.code)]);
  const unit = new Map(rows.map((r) => [r.code as string, Number(r.unit_price)]));
  const missing = items.filter((i) => !unit.has(i.code)).map((i) => i.code);
  if (missing.length) return `Estos productos no están en el catálogo: ${missing.join(', ')}.`;
  const normal = round2(items.reduce((s, i) => s + unit.get(i.code)! * i.quantity, 0));
  if (price > normal + 0.5) return `El precio de la promo (${price}) no puede ser mayor que la suma de los productos sueltos (${normal}).`;
  if (user.role !== 'admin') {
    const max = await sellerMaxDiscount(db);
    const pct = normal > 0 ? ((normal - price) / normal) * 100 : 0;
    if (pct > max + 0.01) {
      const min = Math.ceil(normal * (1 - max / 100));
      return `El descuento máximo para tus promos es ${max}%: con estos productos la promo tiene que costar al menos ${min}.`;
    }
  }
  return null;
}

async function ownerFor(user: AuthClaims, ownerId: string | null | undefined): Promise<{ id: string | null; name: string | null } | string> {
  // Vendedores y repartidores: sus promos son siempre suyas.
  if (user.role !== 'admin') return { id: user.sub, name: user.name };
  if (!ownerId) return { id: null, name: null };
  const { rows } = await pool.query(`select name from staff where id = $1 and active`, [ownerId]);
  if (!rows[0]) return 'La persona elegida no existe o está desactivada.';
  return { id: ownerId, name: rows[0].name };
}

promosRouter.post('/promos', requireAuth, requireRole('admin', 'vendedor', 'repartidor'), async (req, res) => {
  const parsed = promoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Revisá los datos de la promo: nombre, precio y al menos un producto.' });
    return;
  }
  const p = parsed.data;
  const user = req.user!;
  const items = mergeItems(p.items);
  const owner = await ownerFor(user, p.ownerId);
  if (typeof owner === 'string') {
    res.status(400).json({ error: owner });
    return;
  }
  const client = await pool.connect();
  const id = `promo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  try {
    await client.query('begin');
    const err = await checkPromo(client, user, items, p.price);
    if (err) {
      await client.query('rollback');
      res.status(400).json({ error: err });
      return;
    }
    const now = Date.now();
    await client.query(
      `insert into promos (id, name, description, price, owner_id, owner_name, created_by, created_by_name, created_by_role, active, valid_until, created_at_ms, updated_at_ms)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)`,
      [id, p.name, p.description || null, p.price, owner.id, owner.name, user.sub, user.name, user.role, p.active ?? true, p.validUntil || null, now]
    );
    for (let i = 0; i < items.length; i++) {
      await client.query(`insert into promo_items (promo_id, code, quantity, position) values ($1,$2,$3,$4)`, [id, items[i].code, items[i].quantity, i]);
    }
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
  await logActivity(user, 'promo.create', `Creó la promo "${p.name}" a ${p.price}${owner.name ? ` (para ${owner.name})` : user.role === 'admin' ? ' (para todos)' : ''}`);
  const [promo] = await loadPromos(user, [id]);
  res.json({ promo });
});

/** Trae la promo si el usuario puede modificarla (admin: todas; el resto: las que creó). */
type Editable = { row: { id: string; name: string; price: string; created_by: string } } | { status: number; error: string };
async function editable(db: Pick<PoolClient, 'query'>, user: AuthClaims, id: string): Promise<Editable> {
  const { rows } = await db.query(`select id, name, price, created_by from promos where id = $1 for update`, [id]);
  const row = rows[0];
  if (!row) return { status: 404, error: 'Promo no encontrada.' };
  if (user.role !== 'admin' && row.created_by !== user.sub) return { status: 403, error: 'Solo podés cambiar las promos que armaste vos.' };
  return { row };
}

promosRouter.patch('/promos/:id', requireAuth, requireRole('admin', 'vendedor', 'repartidor'), async (req, res) => {
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const p = parsed.data;
  const user = req.user!;
  const client = await pool.connect();
  let name: string;
  try {
    await client.query('begin');
    const found = await editable(client, user, req.params.id);
    if ('error' in found) {
      await client.query('rollback');
      res.status(found.status).json({ error: found.error });
      return;
    }
    name = p.name ?? found.row.name;
    // Si cambian los productos o el precio, se vuelve a validar el combo completo.
    if (p.items || p.price !== undefined) {
      const items = p.items
        ? mergeItems(p.items)
        : (await client.query(`select code, quantity from promo_items where promo_id = $1`, [req.params.id])).rows.map((r) => ({ code: r.code as string, quantity: Number(r.quantity) }));
      const err = await checkPromo(client, user, items, p.price ?? Number(found.row.price));
      if (err) {
        await client.query('rollback');
        res.status(400).json({ error: err });
        return;
      }
      if (p.items) {
        await client.query(`delete from promo_items where promo_id = $1`, [req.params.id]);
        for (let i = 0; i < items.length; i++) {
          await client.query(`insert into promo_items (promo_id, code, quantity, position) values ($1,$2,$3,$4)`, [req.params.id, items[i].code, items[i].quantity, i]);
        }
      }
    }
    const sets: string[] = [];
    const params: unknown[] = [req.params.id];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    if (p.name !== undefined) set('name', p.name);
    if (p.description !== undefined) set('description', p.description || null);
    if (p.price !== undefined) set('price', p.price);
    if (p.active !== undefined) set('active', p.active);
    if (p.validUntil !== undefined) set('valid_until', p.validUntil || null);
    if (p.ownerId !== undefined && user.role === 'admin') {
      const owner = await ownerFor(user, p.ownerId);
      if (typeof owner === 'string') {
        await client.query('rollback');
        res.status(400).json({ error: owner });
        return;
      }
      set('owner_id', owner.id);
      set('owner_name', owner.name);
    }
    set('updated_at_ms', Date.now());
    await client.query(`update promos set ${sets.join(', ')} where id = $1`, params);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
  const what = p.active === false ? 'pausó' : p.active === true && Object.keys(p).length === 1 ? 'activó' : 'modificó';
  await logActivity(user, 'promo.update', `${what[0].toUpperCase()}${what.slice(1)} la promo "${name}"`);
  const [promo] = await loadPromos(user, [req.params.id]);
  res.json({ promo });
});

promosRouter.delete('/promos/:id', requireAuth, requireRole('admin', 'vendedor', 'repartidor'), async (req, res) => {
  const user = req.user!;
  const client = await pool.connect();
  let name: string;
  try {
    await client.query('begin');
    const found = await editable(client, user, req.params.id);
    if ('error' in found) {
      await client.query('rollback');
      res.status(found.status).json({ error: found.error });
      return;
    }
    name = found.row.name;
    // Las ventas ya hechas conservan qué productos llevaba la promo (sale_items.components).
    await client.query(`delete from promos where id = $1`, [req.params.id]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
  await logActivity(user, 'promo.delete', `Eliminó la promo "${name}"`);
  res.json({ ok: true });
});

promosRouter.put('/promos/settings', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = z.object({ sellerMaxDiscount: z.number().min(0).max(90) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'El descuento máximo va de 0 a 90%.' });
    return;
  }
  await pool.query(`update promo_settings set seller_max_discount = $1, updated_at_ms = $2 where id = 1`, [parsed.data.sellerMaxDiscount, Date.now()]);
  await logActivity(req.user!, 'promo.settings', `Descuento máximo de las promos de vendedores: ${parsed.data.sellerMaxDiscount}%`);
  res.json({ ok: true });
});
