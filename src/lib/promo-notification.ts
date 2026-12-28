// Tells advertising apart from the notifications that may matter for money. It only
// decides what the list hides at first: nothing is deleted, and in doubt it is shown.

/** Money that moved, or an order or trip of yours: always shown. */
const ACTIVITY =
  /pagaste|tu pago|pago (aprobado|exitoso|realizado|recibido|rechazado)|compraste|compra (aprobada|realizada|rechazada|exitosa|en |por )|cobro|cobramos|se cobr|reembols|devoluci|devolvimos|devuelt|abon(o|amos|ado)|transferencia|transferiste|recibiste|enviaste|te enviaron|retir(o|aste)|d[eé]bito|consignaci|saldo|factura|tu (pedido|orden|viaje)|payment|paid|refund|charged|receipt/i;

const ADVERTISING =
  /\d+\s?% ?(off\b|menos|de (descuento|dcto|dto))|\boff\b|descuento|\bdcto\b|\bpromo|oferta|cup[oó]n|aprovecha|gratis|sin costo de env[ií]o|t ?& ?c\b|t[eé]rminos y condiciones|aplican (condiciones|t[eé]rminos)|antes \$|\b2 ?x ?1\b|pide (ya|ahora|un)\b|solo (por )?hoy/i;

export function isPromotion(title: string, body: string): boolean {
  const all = `${title} ${body}`;
  return ADVERTISING.test(all) && !ACTIVITY.test(all);
}
