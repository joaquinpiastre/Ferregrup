// Agrega los ítems de una venta/cotización como JSON, en el orden en que se cargaron
// (json_agg sin order by no garantiza ningún orden); el alias de la tabla de ítems debe ser `i`.
export const itemsJsonAgg = `
  coalesce(
    json_agg(
      json_build_object(
        'code', i.code,
        'description', i.description,
        'quantity', i.quantity,
        'unitPrice', i.unit_price,
        'subtotal', i.subtotal
      ) order by i.position
    ) filter (where i.id is not null),
    '[]'::json
  ) as items
`;

// Igual que itemsJsonAgg pero para ventas: un renglón puede ser una promo, con los productos que llevaba.
export const saleItemsJsonAgg = `
  coalesce(
    json_agg(
      json_build_object(
        'code', i.code,
        'description', i.description,
        'quantity', i.quantity,
        'unitPrice', i.unit_price,
        'subtotal', i.subtotal,
        'promoId', i.promo_id,
        'components', i.components
      ) order by i.position
    ) filter (where i.id is not null),
    '[]'::json
  ) as items
`;

// Agrega las cuotas de una venta como JSON (subconsulta correlacionada, no depende
// de join/group by); el alias de la tabla `sales` en la consulta externa debe ser `s`.
export const installmentsJsonAgg = `
  coalesce(
    (select json_agg(
       json_build_object(
         'id', si.id,
         'number', si.number,
         'amount', si.amount,
         'dueDate', si.due_date,
         'paid', coalesce((select sum(ip.amount) from installment_payments ip where ip.installment_id = si.id), 0),
         'payments', coalesce((
           select json_agg(json_build_object('paymentId', ip.payment_id, 'amount', ip.amount, 'createdAt', p.created_at_ms) order by p.created_at_ms)
           from installment_payments ip join payments p on p.id = ip.payment_id
           where ip.installment_id = si.id
         ), '[]'::json)
       ) order by si.number
     )
     from sale_installments si where si.sale_id = s.id),
    '[]'::json
  ) as installments
`;
