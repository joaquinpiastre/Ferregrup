import { pool } from './db/client.js';

// ─── Cómo se reparten los cobros entre las cuotas ───────────────────────────────
// Antes una cuota solo figuraba pagada si el cobro se cargaba apuntando a ella: un cobro
// general bajaba el saldo pero las cuotas seguían atrasadas, y lo pagado de más se perdía.
// Ahora, por cliente:
//   1. Un cobro cargado a una cuota paga esa cuota; lo que sobra queda libre.
//   2. Un cobro hecho al momento de una venta paga esa venta; lo que sobra queda libre.
//   3. Lo libre (y los cobros generales), por orden de fecha, paga la deuda más vieja sin pagar.
// La parte de una venta sin cuotas (o lo que no cubren sus cuotas) es una deuda más, que vence el
// día de la venta. Lo que sobra después de pagar todo es saldo a favor: se aplica solo cuando
// aparece una deuda nueva.

const TZ = 'America/Argentina/Buenos_Aires';

interface Due {
  installmentId: string | null;
  saleId: string;
  account: string;
  dueDate: string;
  saleAt: number;
  number: number;
  remaining: number;
}

interface Pay {
  id: string;
  account: string;
  amount: number;
  installmentId: string | null;
  saleId: string | null;
  at: number;
}

const cents = (n: number) => Math.round(n * 100);

function arDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: TZ });
}

/** Reparte los cobros entre las deudas. Devuelve [cobro, cuota, centavos]. Exportada para probarla. */
export function allocate(dues: Due[], pays: Pay[]): [string, string, number][] {
  const out: [string, string, number][] = [];
  const byAccount = new Map<string, Due[]>();
  for (const d of dues) {
    const list = byAccount.get(d.account) ?? [];
    list.push(d);
    byAccount.set(d.account, list);
  }
  for (const list of byAccount.values()) {
    list.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.saleAt - b.saleAt || a.number - b.number);
  }
  const byInstallment = new Map<string, Due>();
  const bySale = new Map<string, Due[]>();
  for (const d of dues) {
    if (d.installmentId) byInstallment.set(d.installmentId, d);
    const list = bySale.get(d.saleId) ?? [];
    list.push(d);
    bySale.set(d.saleId, list);
  }
  for (const list of bySale.values()) list.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number - b.number);

  const sorted = [...pays].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const apply = (p: Pay, d: Due, left: number): number => {
    const take = Math.min(left, d.remaining);
    if (take <= 0) return left;
    d.remaining -= take;
    if (d.installmentId) out.push([p.id, d.installmentId, take]);
    return left - take;
  };

  // Pasos 1 y 2: lo que se cobró para algo puntual.
  const free: { p: Pay; left: number }[] = [];
  for (const p of sorted) {
    let left = cents(p.amount);
    if (p.installmentId && byInstallment.has(p.installmentId)) {
      left = apply(p, byInstallment.get(p.installmentId)!, left);
    } else if (p.saleId && bySale.has(p.saleId)) {
      for (const d of bySale.get(p.saleId)!) if (left > 0) left = apply(p, d, left);
    }
    if (left > 0) free.push({ p, left });
  }
  // Paso 3: lo libre, a la deuda más vieja del cliente.
  for (const f of free) {
    const list = byAccount.get(f.p.account);
    if (!list) continue;
    for (const d of list) {
      if (f.left <= 0) break;
      if (d.remaining > 0) f.left = apply(f.p, d, f.left);
    }
  }
  return out;
}

async function recompute(): Promise<void> {
  const { rows: ver } = await pool.query(`select v, computed from ledger_version where id = 1`);
  if (ver.length === 0 || String(ver[0].v) === String(ver[0].computed)) return;
  const version = ver[0].v;

  const [{ rows: inst }, { rows: sales }, { rows: payments }] = await Promise.all([
    pool.query(
      `select si.id, si.sale_id as "saleId", si.number, si.amount, si.due_date::text as "dueDate"
       from sale_installments si`
    ),
    pool.query(`select id, client_id as "clientId", amount, created_at_ms as "at" from sales`),
    pool.query(
      `select id, client_id as "clientId", amount, installment_id as "installmentId", sale_id as "saleId", created_at_ms as "at"
       from payments`
    ),
  ]);

  const saleInfo = new Map<string, { account: string; at: number; amount: number; covered: number }>();
  for (const s of sales) {
    saleInfo.set(s.id, { account: s.clientId ?? `sale:${s.id}`, at: Number(s.at), amount: cents(Number(s.amount)), covered: 0 });
  }
  const dues: Due[] = [];
  const installmentSale = new Map<string, string>();
  for (const i of inst) {
    const s = saleInfo.get(i.saleId);
    if (!s) continue;
    const amount = cents(Number(i.amount));
    s.covered += amount;
    installmentSale.set(i.id, i.saleId);
    dues.push({
      installmentId: i.id,
      saleId: i.saleId,
      account: s.account,
      dueDate: i.dueDate ?? '9999-12-31',
      saleAt: s.at,
      number: Number(i.number),
      remaining: amount,
    });
  }
  // Lo que las cuotas no cubren (o la venta entera, si no tiene cuotas) vence el día de la venta.
  for (const [saleId, s] of saleInfo) {
    const rest = s.amount - s.covered;
    if (rest > 0) dues.push({ installmentId: null, saleId, account: s.account, dueDate: arDay(s.at), saleAt: s.at, number: 0, remaining: rest });
  }

  const pays: Pay[] = [];
  for (const p of payments) {
    const saleOf = p.installmentId ? installmentSale.get(p.installmentId) : p.saleId ?? undefined;
    const account = p.clientId ?? (saleOf ? saleInfo.get(saleOf)?.account : undefined);
    if (!account) continue;
    pays.push({
      id: p.id,
      account,
      amount: Number(p.amount),
      installmentId: p.installmentId ?? null,
      saleId: p.saleId ?? null,
      at: Number(p.at),
    });
  }

  const rows = allocate(dues, pays);
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from installment_payments');
    const CHUNK = 5000;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      await client.query(
        `insert into installment_payments (payment_id, installment_id, amount)
         select * from unnest($1::text[], $2::text[], $3::numeric[])`,
        [part.map((r) => r[0]), part.map((r) => r[1]), part.map((r) => r[2] / 100)]
      );
    }
    await client.query(`update ledger_version set computed = $1 where id = 1`, [version]);
    await client.query('commit');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

let running: Promise<void> | null = null;

/**
 * Deja al día el reparto de cobros entre cuotas antes de leerlo. Si nada cambió es una consulta
 * mínima; si cambió algo, lo rehace (cualquiera sea el camino del cambio: pantalla, asistente o script).
 */
export async function ensureAllocations(): Promise<void> {
  // Si ya se está rehaciendo, se espera esa vuelta y se mira de nuevo (pudo cambiar algo mientras).
  for (let i = 0; i < 3; i++) {
    if (!running) {
      running = recompute().finally(() => { running = null; });
      try {
        await running;
      } catch (e) {
        console.error('No se pudo repartir los cobros entre las cuotas:', e);
      }
      return;
    }
    await running.catch(() => {});
  }
}
