// Tells advertising apart from the notifications that may matter for money. It only
// decides what the list hides at first: nothing is deleted, and in doubt it is shown.

/** Money that moved, or an order or trip of yours: always shown. */
const ACTIVITY =
  /pagaste|tu pago|pago (aprobado|exitoso|realizado|recibido|rechazado)|compraste|compra (aprobada|realizada|rechazada|exitosa|en |por )|cobro|cobramos|se cobr|reembols|devoluci|devolvimos|devuelt|abon(o|amos|ado)|transferencia|transferiste|recibiste|enviaste|te enviaron|retir(o|aste)|d[eé]bito|consignaci|saldo|factura|cuota|vence|(with|con) (visa|mastercard)|hiciste (un )?(env[ií]o|pago|compra)|tu compra fue|se (abon|debit|consign|retir)|env[ií]o exitoso|te llegaron|compra internacional|total:? ?\$|tarifa|payment|paid|refund|charged|receipt/i;

/** An order or trip of yours: shown, unless the text is plainly an offer on it. */
const YOURS = /tu (pedido|orden|viaje|conductor|repartidor)/i;

/** Words that report how an order or trip of yours stands. */
const ORDER_STATE = /confirmad|en camino|entregad|terminad|finalizad|lleg[oó] tu|tu [a-z]+ (ya )?lleg[oó]/i;

/** An offer whatever it is about: a percentage off, or a price before and after. */
const OFFER = /\d+\s?% ?(off\b|menos|de (descuento|dcto|dto))|antes \$[^]*ahora \$/i;

/** Whether it reports something of the person's own, so no rule or model may hide it. */
const isOwn = (all: string) => ACTIVITY.test(all) || ORDER_STATE.test(all) || (YOURS.test(all) && !OFFER.test(all));

const ADVERTISING =
  /\d+\s?% ?(off\b|menos|de (descuento|dcto|dto))|\boff\b|descuento|\bdcto\b|\bpromo|oferta|cup[oó]n|aprovecha|gratis|sin costo de env[ií]o|t ?& ?c\b|\bt ?y ?cs?\b|\bt ?& ?cs\b|t[eé]rminos y condiciones|aplican (condiciones|t[eé]rminos)|antes \$|\b2 ?x ?1\b|pide (ya|ahora|un)\b|solo (por )?hoy/i;

/** `modelAd` is what the model said about it, when it was asked (lib/phone-ads.ts). */
export function isPromotion(title: string, body: string, modelAd?: boolean | null): boolean {
  const all = `${title} ${body}`;
  return !isOwn(all) && (modelAd === true || ADVERTISING.test(all));
}

// Shops and ride apps, where advertising comes from. Never a bank or a wallet.
const SHOP_APP = /uber|didi|rappi|mercado ?libre|aliexpress|temu|shein|amazon/i;
const MONEY_APP = /pay\b|pago|card|cr[eé]dito|wallet|billetera|banco|bank/i;

/** Whether the model may be asked: a shop or ride app, and neither rule decides it. */
export function mayAskModel(app: string, appLabel: string, title: string, body: string): boolean {
  const name = `${app} ${appLabel}`;
  const all = `${title} ${body}`;
  return SHOP_APP.test(name) && !MONEY_APP.test(name) && !isOwn(all) && !ADVERTISING.test(all);
}
