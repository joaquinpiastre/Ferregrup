import { Router } from 'express';
import { z } from 'zod';
import { invalidateStaffCache, requireAuth, requireRole } from '../auth.js';
import { pool } from '../db/client.js';
import { logActivity } from '../activityLog.js';

export const teamRouter = Router();

const ROLES = ['admin', 'repartidor', 'vendedor', 'cobrador', 'transporte'] as const;

teamRouter.get('/team', requireAuth, requireRole('admin'), async (_req, res) => {
  const { rows } = await pool.query(
    `select s.id, s.name, s.role, s.active, s.wholesale,
       coalesce((select json_agg(sz.zone_id) from staff_zones sz where sz.staff_id = s.id), '[]'::json) as "zoneIds"
     from staff s order by s.active desc, s.role, s.name`
  );
  res.json({ staff: rows });
});

// Zonas de venta de una persona (vendedor, repartidor, cobrador o transporte).
teamRouter.put('/team/:id/zones', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = z.object({ zoneIds: z.array(z.string().min(1)).max(50) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Datos inválidos.' });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query(`select name from staff where id = $1`, [req.params.id]);
    if (!rows[0]) {
      await client.query('rollback');
      res.status(404).json({ error: 'Usuario no encontrado.' });
      return;
    }
    await client.query(`delete from staff_zones where staff_id = $1`, [req.params.id]);
    if (parsed.data.zoneIds.length) {
      await client.query(
        `insert into staff_zones (staff_id, zone_id) select $1, z.id from zones z where z.id = any($2::text[]) on conflict do nothing`,
        [req.params.id, parsed.data.zoneIds]
      );
    }
    await client.query('commit');
    await logActivity(req.user!, 'team.update', `Cambió las zonas de ${rows[0].name}`);
    res.json({ ok: true });
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
});

const createSchema = z.object({
  id: z.string().trim().min(2).regex(/^[a-zA-Z0-9._-]+$/, 'Usuario inválido.'),
  name: z.string().trim().min(2),
  pin: z.string().regex(/^\d{4}$/),
  role: z.enum(ROLES),
  wholesale: z.boolean().optional(),
});

teamRouter.post('/team', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos.' });
    return;
  }
  const { id, name, pin, role } = parsed.data;
  const wholesale = parsed.data.wholesale ?? role === 'vendedor';
  // Crear nunca pisa a alguien existente (antes sobrescribía nombre, PIN y rol de ese usuario).
  const ins = await pool.query(
    `insert into staff (id, name, pin, role, wholesale) values ($1,$2,$3,$4,$5) on conflict (id) do nothing`,
    [id, name, pin, role, wholesale]
  );
  if (ins.rowCount === 0) {
    res.status(409).json({ error: `Ya existe el usuario @${id}. Si está inactivo, activalo desde la lista.` });
    return;
  }
  await logActivity(req.user!, 'team.create', `Creó el usuario ${name} (@${id}, ${role})`);
  res.json({ ok: true, staff: { id, name, role } });
});

const updateSchema = z
  .object({
    name: z.string().trim().min(2).optional(),
    pin: z.string().regex(/^\d{4}$/).optional(),
    active: z.boolean().optional(),
    role: z.enum(ROLES).optional(),
    wholesale: z.boolean().optional(),
  })
  .refine((x) => x.name !== undefined || x.pin !== undefined || x.active !== undefined || x.role !== undefined || x.wholesale !== undefined, {
    message: 'Enviá al menos un campo para actualizar.',
  });

teamRouter.patch('/team/:id', requireAuth, requireRole('admin'), async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos.' });
    return;
  }
  const { rows } = await pool.query(`select * from staff where id = $1`, [req.params.id]);
  if (rows.length === 0) {
    res.status(404).json({ error: 'Usuario no encontrado.' });
    return;
  }
  const prev = rows[0];
  const p = parsed.data;
  const losesAdmin = prev.role === 'admin' && prev.active && (p.active === false || (p.role !== undefined && p.role !== 'admin'));
  if (losesAdmin) {
    const { rows: admins } = await pool.query(`select count(*)::int as n from staff where role = 'admin' and active and id <> $1`, [req.params.id]);
    if (admins[0].n === 0) {
      res.status(400).json({ error: 'Tiene que quedar al menos un administrador activo.' });
      return;
    }
  }
  await pool.query(
    `update staff set name = $2, pin = $3, active = $4, role = $5, wholesale = $6 where id = $1`,
    [req.params.id, p.name ?? prev.name, p.pin ?? prev.pin, p.active ?? prev.active, p.role ?? prev.role, p.wholesale ?? prev.wholesale]
  );
  invalidateStaffCache(req.params.id);
  await logActivity(req.user!, 'team.update', `Actualizó el usuario @${req.params.id}`);
  res.json({ ok: true });
});
