import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { pool } from '../db/client.js';
import { addDays, arToday, cachedCollections, loadInstallmentsWindow, mondayOf, paidUntil, type InstallmentRow } from '../collections.js';

export const goalsRouter = Router();

const UPCOMING_WEEKS = 4;
// Semanas cerradas que se muestran en el historial. Más atrás no se calcula: con el historial
// de las cuentas corrientes cargado serían cientos de semanas por vendedor en cada refresco.
const HISTORY_WEEKS = 12;
const round2 = (n: number) => Math.round(n * 100) / 100;

// El objetivo de un repartidor ya no se carga a mano: en cada semana es lo que le toca cobrar
// de las cuotas de sus ventas — las que vencen esa semana más lo que arrastra sin cobrar de
// semanas anteriores. Lo cobrado es lo aplicado a esas cuotas durante la semana.
function weeksForCourier(installments: InstallmentRow[], today: string, historyStart: string) {
  const thisWeek = mondayOf(today);
  const dueWeeks = installments.map((i) => mondayOf(i.dueDate)).sort();
  const first = dueWeeks[0] ?? thisWeek;
  const last = [dueWeeks[dueWeeks.length - 1] ?? thisWeek, thisWeek].sort().pop()!;
  const lastShown = last < addDays(thisWeek, UPCOMING_WEEKS * 7) ? last : addDays(thisWeek, UPCOMING_WEEKS * 7);
  // Desde la primera semana con cuotas, pero nunca más atrás que el historial que se muestra.
  const earliest = first < thisWeek ? first : thisWeek;
  const from = earliest < historyStart ? historyStart : earliest;

  const weeks = [];
  for (let ws = from; ws <= lastShown; ws = addDays(ws, 7)) {
    const we = addDays(ws, 7);
    let due = 0;
    let carry = 0;
    let collected = 0;
    for (const inst of installments) {
      // Lo que quedaba por cobrar de la cuota al empezar la semana (si se pagó por adelantado,
      // no vuelve a sumar al objetivo de la semana en que vence).
      const remainingAtStart = Math.max(0, inst.amount - paidUntil(inst, ws));
      if (inst.dueDate >= ws && inst.dueDate < we) due += remainingAtStart;
      if (inst.dueDate < ws) carry += remainingAtStart;
      // Lo cobrado cuenta para esta semana solo si es de una cuota que forma su objetivo; un
      // adelanto de una cuota futura baja el objetivo de la semana en que vence.
      if (inst.dueDate < we) for (const p of inst.payments) if (p.day >= ws && p.day < we) collected += p.amount;
    }
    const target = due + carry;
    weeks.push({
      weekStart: ws,
      weekEnd: addDays(ws, 6),
      state: ws < thisWeek ? 'pasada' : ws === thisWeek ? 'actual' : 'futura',
      due: round2(due),
      carry: round2(carry),
      target: round2(target),
      collected: round2(collected),
      pending: round2(Math.max(0, target - collected)),
    });
  }
  return weeks;
}

goalsRouter.get('/goals', requireAuth, async (req, res) => {
  // Repartidores y vendedores ven solo su objetivo.
  const courierId = req.user!.role !== 'admin' ? req.user!.sub : undefined;
  if (req.user!.role === 'cobrador') {
    res.json({ couriers: await cachedCollections(`goals:cob:${courierId}`, () => computeCollectorGoals(courierId)) });
    return;
  }
  res.json({ couriers: await cachedCollections(`goals:${courierId ?? '*'}`, () => computeGoals(courierId)) });
});

/**
 * Objetivo de los cobradores: lo que vence (más el arrastre) de las cuotas de los clientes que
 * tienen asignados para cobrar, sin importar quién hizo la venta. Si no tiene ninguno asignado,
 * cobra a todos: el objetivo es el de toda la cartera.
 */
async function computeCollectorGoals(onlyId?: string) {
  const today = arToday();
  const thisWeek = mondayOf(today);
  const historyStart = addDays(thisWeek, -HISTORY_WEEKS * 7);
  const { rows: staff } = await pool.query(
    `select id, name from staff where role = 'cobrador' and active = true ${onlyId ? 'and id = $1' : ''}`,
    onlyId ? [onlyId] : []
  );
  const out = [];
  for (const s of staff) {
    const { rows: assigned } = await pool.query(`select 1 from clients where collector_id = $1 limit 1`, [s.id]);
    const list = await loadInstallmentsWindow(historyStart, addDays(thisWeek, (UPCOMING_WEEKS + 1) * 7), undefined, assigned.length ? s.id : undefined);
    out.push({ courierId: s.id as string, courierName: `${s.name} (cobrador)`, weeks: weeksForCourier(list, today, historyStart) });
  }
  return out;
}

async function computeGoals(courierId: string | undefined) {
  const today = arToday();
  const thisWeek = mondayOf(today);
  const historyStart = addDays(thisWeek, -HISTORY_WEEKS * 7);
  const installments = await loadInstallmentsWindow(historyStart, addDays(thisWeek, (UPCOMING_WEEKS + 1) * 7), courierId);

  const byCourier = new Map<string, { name: string; list: InstallmentRow[] }>();
  for (const inst of installments) {
    const entry = byCourier.get(inst.courierId) ?? { name: inst.courierName, list: [] };
    entry.list.push(inst);
    byCourier.set(inst.courierId, entry);
  }

  // El admin ve a todos los vendedores activos, aunque todavía no tengan cuotas (objetivo en 0).
  if (!courierId) {
    const { rows: staff } = await pool.query(`select id, name from staff where role in ('repartidor', 'vendedor') and active = true`);
    for (const s of staff) if (!byCourier.has(s.id)) byCourier.set(s.id, { name: s.name, list: [] });
  }

  const couriers = Array.from(byCourier.entries())
    .map(([id, { name, list }]) => ({
      courierId: id,
      courierName: name,
      weeks: weeksForCourier(list, today, historyStart),
    }))
    .sort((a, b) => a.courierName.localeCompare(b.courierName, 'es'));
  // El admin ve también a los cobradores.
  if (!courierId) couriers.push(...(await computeCollectorGoals()));
  return couriers;
}
