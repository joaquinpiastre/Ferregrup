import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import type { ClientAccount, ClientStatement, ClientStatementEntry, PaymentMethod } from './types';

// Resumen de cuenta corriente de un cliente, para descargar en PDF y mandarle.
// Usa los mismos criterios que la pantalla: "atrasado" = cuotas vencidas antes de esta
// semana; "vence esta semana" = de lunes a domingo.

const money = (n: number) =>
  new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(Math.round(n)).replace(/\s/g, '');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtDay = (d: string) => d.split('-').reverse().join('/');
const dayOfTs = (ts: number) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
function mondayOf(d: string) {
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 = domingo
  return addDays(d, -((dow + 6) % 7));
}
const METHOD_LABEL: Record<PaymentMethod, string> = {
  efectivo: 'efectivo', transferencia: 'transferencia', cheque: 'cheque', echeq: 'echeq', otro: 'otro',
};

function saleLabel(s: ClientStatementEntry): string {
  if (s.description?.trim()) return s.description.trim();
  const items = s.items ?? [];
  if (items.length === 1) {
    const it = items[0];
    return `${it.quantity > 1 ? `${it.quantity} × ` : ''}${it.description}${it.code ? ` (cód. ${it.code})` : ''}`;
  }
  if (items.length > 1) return items.map((it) => `${it.quantity > 1 ? `${it.quantity} × ` : ''}${it.description}`).join(' + ');
  return 'Venta';
}
const noCodes = (s: string) => s.replace(/\s*\(c[oó]d\.?[^)]*\)/gi, '').replace(/\s{2,}/g, ' ').trim();
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function accountSummaryHtml(account: ClientAccount, statement: ClientStatement, today: string): string {
  const weekStart = mondayOf(today);
  const weekEnd = addDays(weekStart, 7);
  const sales = [...statement.sales].sort((a, b) => a.createdAt - b.createdAt);
  const charged = sales.reduce((s, x) => s + Number(x.amount), 0);
  const paid = statement.payments.reduce((s, x) => s + Number(x.amount), 0);
  const balance = charged - paid;

  // Cuotas sin pagar del todo
  type Open = { label: string; number: number; total: number; due: string; amount: number; remaining: number };
  const open: Open[] = [];
  for (const s of sales) {
    const inst = s.installments ?? [];
    for (const i of inst) {
      const remaining = Number(i.amount) - Number(i.paid);
      if (remaining > 0.5 && i.dueDate) {
        open.push({ label: noCodes(saleLabel(s)), number: i.number, total: s.installmentsTotal ?? inst.length, due: i.dueDate, amount: Number(i.amount), remaining });
      }
    }
  }
  open.sort((a, b) => a.due.localeCompare(b.due) || a.number - b.number);
  const overdue = open.filter((o) => o.due < weekStart);
  const thisWeek = open.filter((o) => o.due >= weekStart && o.due < weekEnd);
  const upcoming = open.filter((o) => o.due >= weekStart);
  const overdueTotal = overdue.reduce((s, o) => s + o.remaining, 0);
  const weekTotal = thisWeek.reduce((s, o) => s + o.remaining, 0);

  // Saldo por compra. Lo cobrado que no quedó en cuotas paga las compras sin cuotas, de la más vieja a la más nueva.
  const paidToInstallments = sales.reduce((s, x) => s + (x.installments ?? []).reduce((t, i) => t + Number(i.paid), 0), 0);
  let loose = Math.max(0, paid - paidToInstallments);
  const pending = sales.map((s) => {
    const inst = s.installments ?? [];
    let saldo: number;
    let plan: string;
    if (inst.length) {
      saldo = inst.reduce((t, i) => t + Math.max(0, Number(i.amount) - Number(i.paid)), 0);
      const amounts = inst.map((i) => Math.round(Number(i.amount)));
      plan = amounts.every((a) => Math.abs(a - amounts[0]) <= 1) ? `${inst.length} x ${money(amounts[0])}` : `${inst.length} cuotas`;
    } else {
      const used = Math.min(loose, Number(s.amount));
      loose -= used;
      saldo = Number(s.amount) - used;
      plan = 'Sin cuotas';
    }
    return { s, saldo, plan };
  }).filter((p) => p.saldo > 0.5);
  const pendingTotal = pending.reduce((t, p) => t + p.saldo, 0);

  // Próximos vencimientos, agrupados por fecha
  const byDate = new Map<string, Open[]>();
  for (const o of upcoming) byDate.set(o.due, [...(byDate.get(o.due) ?? []), o]);
  const upcomingRows = [...byDate.entries()].map(([due, list]) => ({
    due,
    detail: list.length <= 3
      ? list.map((o) => `${short(o.label, 40)} · cuota ${o.number}/${o.total}`).join(' · ')
      : `${list.slice(0, 2).map((o) => `${short(o.label, 34)} · cuota ${o.number}/${o.total}`).join(' · ')} · y ${list.length - 2} cuotas más`,
    amount: list.reduce((t, o) => t + o.remaining, 0),
  }));
  const upcomingTotal = upcomingRows.reduce((t, r) => t + r.amount, 0);

  const lastPay = [...statement.payments].sort((a, b) => b.createdAt - a.createdAt)[0];
  const lastDay = lastPay ? dayOfTs(lastPay.createdAt) : '';
  const lastDayPays = statement.payments.filter((p) => dayOfTs(p.createdAt) === lastDay);
  const lastDayTotal = lastDayPays.reduce((t, p) => t + Number(p.amount), 0);
  const lastDayMethods = [...new Set(lastDayPays.map((p) => (p.method ? METHOD_LABEL[p.method] ?? p.method : '')).filter(Boolean))].join(' y ');
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  const firstWeek = thisWeek[0];
  const info = (label: string, value?: string | null) =>
    `<div class="kv"><b>${label}:</b><span>${value?.trim() ? esc(value.trim()) : '—'}</span></div>`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Resumen de cuenta — ${esc(account.name)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; font-size: 12.5px; background: #fff; padding: 26px 36px 20px; width: 794px; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 14px; border-bottom: 3px solid #F07B1A; }
  .top img { width: 200px; display: block; }
  .top .dist { color: #F07B1A; font-weight: 800; font-size: 11px; letter-spacing: .42em; margin: 6px 0 0 34px; }
  .top .ttl { text-align: right; }
  .top .ttl h1 { font-size: 26px; font-weight: 900; letter-spacing: .01em; }
  .top .ttl div { color: #555; margin-top: 6px; font-size: 13px; }
  h2 { color: #F07B1A; font-size: 14px; font-weight: 800; margin: 16px 0 7px; text-transform: uppercase; }
  .client { display: grid; grid-template-columns: 1.4fr 1fr; gap: 5px 30px; }
  .kv { display: flex; gap: 12px; font-size: 13px; }
  .kv b { min-width: 74px; }
  .cards { display: grid; grid-template-columns: 1.15fr 1fr 1fr; border: 1px solid #ccc; margin-top: 14px; }
  .card { padding: 9px 13px; border-right: 1px solid #ccc; }
  .card:last-child { border-right: none; }
  .card .l { color: #555; font-size: 12.5px; }
  .card .v { font-size: 24px; font-weight: 900; margin: 6px 0 5px; }
  .card .s { color: #555; font-size: 10.5px; white-space: nowrap; }
  .red { color: #D92D20; }
  .orange { color: #F07B1A; }
  table { width: 100%; border-collapse: separate; border-spacing: 0; }
  th { background: #111; color: #fff; font-size: 10.5px; font-weight: 800; text-transform: uppercase; padding: 6px 9px; text-align: left; }
  td { padding: 5px 9px; font-size: 12px; vertical-align: top; }
  tr:nth-child(even) td { background: #f4f4f4; }
  .num { text-align: right; white-space: nowrap; }
  .c { text-align: center; white-space: nowrap; }
  tr.tot td { background: #fff !important; border-bottom: 1.5px solid #111; border-top: 1.5px solid #111; font-weight: 800; }
  .empty { color: #666; font-style: italic; padding: 8px 0; }
  .foot { color: #555; font-size: 11px; margin-top: 12px; }
  .bottom { margin-top: 14px; border-top: 3px solid #F07B1A; padding-top: 8px; text-align: center; font-weight: 800; font-size: 11.5px; color: #444; }
</style>
</head>
<body>
  <div class="top">
    <div><img src="${origin}/mana-logo-print.png" alt="El Maná"><div class="dist">DISTRIBUIDORA</div></div>
    <div class="ttl"><h1>RESUMEN DE CUENTA</h1><div>Al ${fmtDay(today)}</div></div>
  </div>

  <h2>Datos del cliente</h2>
  <div class="client">
    ${info('Cliente', account.name)}${info('DNI', account.dni)}
    ${info('Domicilio', [account.address, account.city].filter((x) => x?.trim()).join(', '))}${info('Celular', account.phone)}
    ${info('Vendedor', account.seller)}
  </div>

  <div class="cards">
    <div class="card"><div class="l">${balance < -0.5 ? 'Saldo a favor' : 'Saldo total'}</div><div class="v">${money(Math.abs(balance))}</div>
      <div class="s">Comprado ${money(charged)} · Pagado ${money(paid)}</div></div>
    <div class="card"><div class="l">Atrasado</div><div class="v ${overdueTotal > 0.5 ? 'red' : ''}">${money(overdueTotal)}</div>
      <div class="s">${overdue.length ? `${overdue.length} cuota${overdue.length === 1 ? '' : 's'} vencida${overdue.length === 1 ? '' : 's'}` : 'Sin cuotas vencidas'}</div></div>
    <div class="card"><div class="l">Vence esta semana</div><div class="v orange">${money(weekTotal)}</div>
      <div class="s">${firstWeek ? `Cuota ${firstWeek.number}/${firstWeek.total} · vence ${fmtDay(firstWeek.due).slice(0, 5)}` : 'Nada vence esta semana'}</div></div>
  </div>

  <h2>Cuotas vencidas (atrasado)</h2>
  ${overdue.length ? `<table>
    <tr><th>Producto</th><th class="c">Cuota</th><th class="c">Venció</th><th class="num">Estado</th><th class="num">Debe</th></tr>
    ${overdue.map((o) => `<tr><td>${esc(short(o.label, 60))}</td><td class="c">${o.number}/${o.total}</td><td class="c">${fmtDay(o.due)}</td>
      <td class="num">${o.remaining < o.amount - 0.5 ? 'Parcial' : 'Vencida'}</td><td class="num">${money(o.remaining)}</td></tr>`).join('')}
    <tr class="tot"><td colspan="3"></td><td class="num red">Total atrasado</td><td class="num red">${money(overdueTotal)}</td></tr>
  </table>` : '<div class="empty">No tiene cuotas vencidas.</div>'}

  <h2>Próximos vencimientos</h2>
  ${upcomingRows.length ? `<table>
    <tr><th style="width:110px">Fecha</th><th>Detalle</th><th class="num">Importe</th></tr>
    ${upcomingRows.map((r) => `<tr><td>${fmtDay(r.due)}</td><td>${esc(r.detail)}</td><td class="num">${money(r.amount)}</td></tr>`).join('')}
    <tr class="tot"><td></td><td class="num">Total a vencer</td><td class="num">${money(upcomingTotal)}</td></tr>
  </table>` : '<div class="empty">No tiene cuotas por vencer.</div>'}

  <h2>Compras con saldo pendiente</h2>
  ${pending.length ? `<table>
    <tr><th>Compra</th><th class="c">Fecha</th><th class="c">Plan</th><th class="num">Total</th><th class="num">Saldo</th></tr>
    ${pending.map((p) => `<tr><td>${esc(short(saleLabel(p.s), 90))}</td><td class="c">${fmtDay(dayOfTs(p.s.createdAt))}</td><td class="c">${esc(p.plan)}</td>
      <td class="num">${money(Number(p.s.amount))}</td><td class="num">${money(p.saldo)}</td></tr>`).join('')}
    <tr class="tot"><td colspan="3"></td><td class="num">Saldo total</td><td class="num">${money(pendingTotal)}</td></tr>
  </table>` : '<div class="empty">No tiene compras con saldo pendiente.</div>'}

  <div class="foot">
    ${lastPay ? `Último pago registrado: ${fmtDay(lastDay)} por ${money(lastDayTotal)}${lastDayMethods ? ` (${lastDayMethods})` : ''}.` : 'Todavía no tiene pagos registrados.'}
    Los pagos se aplican primero a la cuota más vieja sin pagar.
    ${balance < -0.5 ? ` El cliente tiene ${money(-balance)} a favor.` : ''}
  </div>
  <div class="bottom">el maná · DISTRIBUIDORA</div>
</body>
</html>`;
}

const PAGE_W = 794; // A4 a 96 dpi
const PAGE_H = 1123;

/**
 * Arma el PDF en A4 cortando las hojas entre filas (nunca por la mitad de una fila) y con
 * imágenes JPEG, para que pese poco y se pueda mandar por WhatsApp.
 */
async function htmlToPdf(html: string, fileName: string): Promise<void> {
  const iframe = document.createElement('iframe');
  Object.assign(iframe.style, { position: 'fixed', top: '-20000px', left: '-20000px', width: `${PAGE_W}px`, height: `${PAGE_H}px`, border: 'none' });
  document.body.appendChild(iframe);
  try {
    await new Promise<void>((resolve) => { iframe.onload = () => resolve(); iframe.srcdoc = html; });
    const doc = iframe.contentDocument;
    if (!doc?.body) return;
    await Promise.all([...doc.images].map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; }))));

    const scale = 1.6;
    const canvas = await html2canvas(doc.body, { scale, backgroundColor: '#ffffff', windowWidth: PAGE_W });
    const totalH = canvas.height / scale;

    // Lugares donde se puede cortar la hoja: arriba de cada título y de cada fila
    // (salvo el encabezado de una tabla y su primera fila, para no dejarlos solos).
    const top = (el: Element) => el.getBoundingClientRect().top + (doc.defaultView?.scrollY ?? 0);
    const cuts: number[] = [];
    doc.querySelectorAll('h2, .foot, .bottom').forEach((el) => cuts.push(top(el) - 6));
    doc.querySelectorAll('table').forEach((t) => t.querySelectorAll('tr').forEach((tr, i) => { if (i >= 2) cuts.push(top(tr)); }));
    cuts.sort((a, b) => a - b);

    const pages: [number, number][] = [];
    let start = 0;
    while (start < totalH - 1) {
      // Las hojas siguientes llevan un margen arriba, así que entra un poco menos.
      let end = start + (pages.length ? PAGE_H - 40 : PAGE_H);
      if (end < totalH) {
        const fit = cuts.filter((c) => c > start + 200 && c <= end);
        if (fit.length) end = fit[fit.length - 1];
      } else {
        end = totalH;
      }
      pages.push([start, end]);
      start = end;
    }

    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    const pw = pdf.internal.pageSize.getWidth();
    const k = pw / PAGE_W;
    pages.forEach(([a, b], i) => {
      const slice = document.createElement('canvas');
      slice.width = canvas.width;
      slice.height = Math.round((b - a) * scale);
      const ctx = slice.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, slice.width, slice.height);
      ctx.drawImage(canvas, 0, Math.round(a * scale), canvas.width, slice.height, 0, 0, slice.width, slice.height);
      // Arriba de las hojas siguientes puede asomar el borde de la fila anterior: lo tapamos.
      if (i > 0) ctx.fillRect(0, 0, slice.width, Math.round(5 * scale));
      if (i > 0) pdf.addPage();
      // En las hojas siguientes, un margen arriba.
      pdf.addImage(slice.toDataURL('image/jpeg', 0.82), 'JPEG', 0, i > 0 ? 28 : 0, pw, (b - a) * k);
    });
    pdf.save(fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`);
  } finally {
    document.body.removeChild(iframe);
  }
}

export async function downloadAccountSummary(account: ClientAccount, statement: ClientStatement): Promise<void> {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  await htmlToPdf(accountSummaryHtml(account, statement, today), `Resumen de cuenta - ${account.name.replace(/[\\/:*?"<>|]/g, '')}`);
}
