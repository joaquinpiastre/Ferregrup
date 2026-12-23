// El sistema trabaja en pesos enteros: no se usan centavos ni comas. Los campos de plata
// aceptan solo cifras y las muestran con punto de miles mientras se escriben ("15.000").

const miles = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });

/** Lo que queda en un campo de pesos al escribir: solo cifras, con punto de miles. Si pegan
 *  un monto con centavos ("1500,50"), se toma la parte entera. */
export function pesosInput(raw: string): string {
  const whole = raw.split(',')[0];
  const digits = whole.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 13);
  return digits ? miles.format(Number(digits)) : '';
}

/** Texto inicial de un campo de pesos para un monto guardado (redondeado al peso). */
export function pesosField(n: unknown): string {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? miles.format(v) : '';
}

/** El monto escrito en un campo de pesos (NaN si está vacío). */
export function parsePesos(s: string | undefined | null): number {
  const digits = (s ?? '').split(',')[0].replace(/\D/g, '');
  return digits ? Number(digits) : NaN;
}
