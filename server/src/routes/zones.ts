import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';

// Zonas de venta (San Rafael, General Alvear, Malargüe…) y ajustes generales del negocio
// (por ahora, el porcentaje del precio mayorista).

export const zonesRouter = Router();

zonesRouter.get('/zones', requireAuth, async (req, res) => {
  const [{ rows: zones }, { rows: mine }] = await Promise.all([
    pool.query(
      `select z.id, z.name, z.active, (select count(*)::int from clients c where c.zone_id = z.id and c.active) as clients
       from zones z order by z.active desc, z.name`
    ),
    pool.query(`select zone_id from staff_zones where staff_id = $1`, [req.user!.sub]),
  ]);
  res.json({ zones, mine: mine.map((r) => r.zone_id as string) });
});

const nameSchema = z.string().trim().min(2).max(60);

zonesRouter.post('/zones', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = z.object({ name: nameSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Poné el nombre de la zona.' });
    return;
  }
  const { rows: dup } = await pool.query(`select id from zones where lower(name) = lower($1)`, [parsed.data.name]);
  if (dup[0]) {
    res.status(409).json({ error: 'Ya existe una zona con ese nombre.' });
    return;
  }
  const id = `zona-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await pool.query(`insert into zones (id, name, created_at_ms) values ($1,$2,$3)`, [id, parsed.data.name, Date.now()]);
  await logActivity(req.user!, 'zone.create', `Creó la zona ${parsed.data.name}`);
  res.json({ zone: { id, name: parsed.data.name, active: true, clients: 0 } });
});

zonesRouter.patch('/zones/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = z.object({ name: nameSchema.optional(), active: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success || (parsed.data.name === undefined && parsed.data.active === undefined)) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const p = parsed.data;
  const upd = await pool.query(`update zones set name = coalesce($2, name), active = coalesce($3, active) where id = $1 returning name`, [
    req.params.id,
    p.name ?? null,
    p.active ?? null,
  ]);
  if (!upd.rows[0]) {
    res.status(404).json({ error: 'Zona no encontrada.' });
    return;
  }
  await logActivity(req.user!, 'zone.update', `Modificó la zona ${upd.rows[0].name}`);
  res.json({ ok: true });
});

// ─── Ajustes generales ──────────────────────────────────────────────────────────

export async function wholesaleDiscount(): Promise<number> {
  const { rows } = await pool.query(`select wholesale_discount from app_settings where id = 1`);
  return Number(rows[0]?.wholesale_discount ?? 0);
}

/** Precio mayorista de un precio de venta, redondeado al peso. */
export const wholesalePrice = (price: number, pct: number) => (pct > 0 ? Math.round(price * (1 - pct / 100)) : price);

zonesRouter.get('/app-settings', requireAuth, async (_req, res) => {
  res.json({ wholesaleDiscount: await wholesaleDiscount() });
});

zonesRouter.put('/app-settings', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = z.object({ wholesaleDiscount: z.number().min(0).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'El descuento mayorista va de 0 a 80%.' });
    return;
  }
  await pool.query(`update app_settings set wholesale_discount = $1, updated_at_ms = $2 where id = 1`, [parsed.data.wholesaleDiscount, Date.now()]);
  await logActivity(req.user!, 'settings.update', `Precio mayorista: ${parsed.data.wholesaleDiscount}% menos que el precio de venta`);
  res.json({ ok: true });
});
