import { z } from 'zod';

// El sistema trabaja en pesos enteros: no se usan centavos. Todo monto que llega (precios,
// cobros, cuotas, deudas) se redondea al peso antes de guardarlo, y la base también guarda
// esas columnas sin decimales (ver schema.sql).

export const toPesos = (n: number) => Math.round(n);

/** Monto en pesos, 0 o más, redondeado al peso. */
export const pesos = () => z.number().finite().nonnegative().transform(toPesos);

/** Monto en pesos mayor a cero, redondeado al peso (un monto que redondeado da 0 no sirve). */
export const pesosPositive = (max = 10_000_000_000) =>
  z.number().finite().max(max).transform(toPesos).pipe(z.number().positive());

/** Monto en pesos que puede ser negativo (ajustes), redondeado al peso. */
export const pesosAny = () => z.number().finite().transform(toPesos);
