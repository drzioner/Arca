// The words the app itself puts into an AI input: what a comparison means, what to do
// next and what to learn. The app decides these from the figures; the model only says them
// kindly. They are part of the payload, so "See what will be sent" shows them.

export interface AiPhrases {
  /** How the model is told to write. */
  language: string;
  /** Neutral names that stand in for debt names and custom categories. */
  debtName: (index: number, kind: "loan" | "credit card") => string;
  ownCategory: (index: number) => string;
  months: (count: string) => string;
  days: (count: number) => string;
  yearly: (rate: string, effective: boolean) => string;
  /** How the period went so far. */
  spentMore: (amount: string) => string;
  keptSome: (amount: string) => string;
  noIncome: (amount: string) => string;
  /** A category or a period against what is usual. */
  alreadyAboveUsual: (usual: string) => string;
  unusual: string;
  percentMore: (pct: string, usual: string) => string;
  percentLess: (pct: string, usual: string) => string;
  doubleOrMore: (usual: string) => string;
  muchMore: (usual: string) => string;
  muchLess: (usual: string) => string;
  noBudgetsNote: string;
  /** A period's spending against the one before. */
  sameAsLast: string;
  moreThanLast: (pct: string) => string;
  lessThanLast: (pct: string) => string;
  muchMoreThanLast: string;
  /** Next steps. */
  coverGap: (amount: string, date: string) => string;
  payOnTimeNoExtra: (amount: string, debt: string) => string;
  payOnTime: (amount: string, debt: string) => string;
  cardMinimum: (debt: string) => string;
  pause: (category: string, date: string) => string;
  extraDebt: (amount: string, debt: string, date: string) => string;
  cushion: (amount: string, date: string) => string;
  overCategory: (category: string, amount: string) => string;
  cutBack: (amount: string) => string;
  setBudgets: string;
  setPayday: string;
  addData: string;
  checkCharges: (count: number) => string;
  spendPerDay: (perDay: string, days: string) => string;
  categorise: (count: number, amount: string) => string;
  littleData: string;
  /** Observations: what stands out this month, one sentence each. */
  noteOver: (category: string, spent: string, over: string) => string;
  noteCompared: (category: string, comparison: string) => string;
  noteCushion: (covers: string, goal: string) => string;
  noteBiggest: (category: string, spent: string) => string;
  /** Concepts: a topic, what it means and an example built from the household's figures. */
  cashFlowTopic: string;
  cashFlowMeaning: string;
  cashFlowExample: (amount: string, date: string) => string;
  interestTopic: string;
  interestMeaning: string;
  interestExample: (debt: string, owed: string, perMonth: string) => string;
  cushionTopic: string;
  cushionMeaning: string;
  cushionExample: (covers: string, goal: string) => string;
  budgetTopic: string;
  budgetMeaning: string;
  budgetExample: (category: string, spent: string) => string;
  budgetNoDataExample: string;
}

const es: AiPhrases = {
  language: 'Spanish as spoken in Colombia, informal "tú" (never "usted" or "vosotros"), with correct accents',
  debtName: (i, kind) => `Deuda ${i} (${kind === "loan" ? "préstamo" : "tarjeta de crédito"})`,
  ownCategory: (i) => `Categoría propia ${i}`,
  months: (n) => (n === "1" ? "1 mes" : `${n} meses`),
  days: (n) => (n === 1 ? "1 día" : `${n} días`),
  yearly: (rate, effective) => `${rate} ${effective ? "efectivo anual" : "al año"}`,
  spentMore: (amount) => `Ha salido ${amount} más de lo que ha entrado`,
  keptSome: (amount) => `De lo que entró, todavía no se han gastado ${amount}`,
  noIncome: (amount) => `Todavía no ha entrado dinero y ya se han gastado ${amount}`,
  alreadyAboveUsual: (usual) => `ya pasó lo de un mes completo normal (cerca de ${usual})`,
  unusual: "antes casi no gastabas en esto",
  percentMore: (pct, usual) => `${pct} más de lo habitual (cerca de ${usual} al mes)`,
  percentLess: (pct, usual) => `${pct} menos de lo habitual (cerca de ${usual} al mes)`,
  doubleOrMore: (usual) => `más del doble de lo habitual (cerca de ${usual} al mes)`,
  muchMore: (usual) => `bastante más de lo habitual (cerca de ${usual} al mes)`,
  muchLess: (usual) => `bastante menos de lo habitual (cerca de ${usual} al mes)`,
  sameAsLast: "parecido al periodo anterior",
  moreThanLast: (pct) => `${pct} más que en el periodo anterior`,
  lessThanLast: (pct) => `${pct} menos que en el periodo anterior`,
  muchMoreThanLast: "más del doble que en el periodo anterior",
  noBudgetsNote: "Lo libre todavía no descuenta mercado, transporte ni otros gastos del día a día, porque no hay presupuestos",
  coverGap: (amount, date) => `Antes del ${date}, consigue o libera ${amount}: deja para después lo que no sea urgente y mira qué pago puedes mover de fecha sin multa`,
  payOnTimeNoExtra: (amount, debt) => `Paga a tiempo la cuota de ${amount} de ${debt} y por ahora no pagues nada de más`,
  payOnTime: (amount, debt) => `Paga a tiempo la cuota de ${amount} de ${debt}`,
  cardMinimum: (debt) => `Revisa el extracto de ${debt} y paga al menos el mínimo antes de la fecha límite`,
  pause: (category, date) => `No gastes más en ${category} hasta el ${date}`,
  extraDebt: (amount, debt, date) => `Antes del ${date}, paga ${amount} extra a ${debt}, que es la deuda más cara; pregunta antes si adelantar pagos tiene algún costo`,
  cushion: (amount, date) => `Antes del ${date}, guarda ${amount} en una cuenta aparte, solo para imprevistos`,
  overCategory: (category, amount) => `En ${category} te pasaste ${amount} del presupuesto: el próximo mes revisa cada semana cuánto llevas`,
  cutBack: (amount) => `El próximo mes gasta al menos ${amount} menos, para que no salga más de lo que entra`,
  setBudgets: "Pon en Arca un presupuesto para mercado, transporte y lo demás del día a día, para saber cuánto queda libre de verdad",
  setPayday: "Anota en Arca cuándo llega tu sueldo, para ver cuánto te queda libre hasta entonces",
  addData: "Registra tus gastos o importa el extracto del banco; con más datos los consejos serán más útiles",
  checkCharges: (n) => `Revisa en Arca ${n === 1 ? "el cobro raro" : `los ${n} cobros raros`} y reclama lo que no reconozcas`,
  spendPerDay: (perDay, days) => `Gasta como máximo ${perDay} al día durante los ${days} que quedan`,
  categorise: (n, amount) => `Ponle categoría a ${n === 1 ? "1 movimiento" : `${n} movimientos`} sin categoría, que suman ${amount}, para saber en qué se va`,
  littleData: "Todavía hay muy pocos datos este mes para sacar conclusiones",
  noteOver: (category, spent, over) => `En ${category} van ${spent}, ${over} por encima del presupuesto`,
  noteCompared: (category, comparison) => `En ${category}: ${comparison}`,
  noteCushion: (covers, goal) => `Tus ahorros cubren ${covers} de gastos y la meta es ${goal}`,
  noteBiggest: (category, spent) => `Donde más plata se ha ido es en ${category}: ${spent}`,
  cashFlowTopic: "Que la plata alcance hasta el próximo pago",
  cashFlowMeaning: "Una cosa es cuánto ganas y otra si el dinero está disponible cuando toca pagar",
  cashFlowExample: (amount, date) => `Hoy faltan ${amount} para llegar al ${date}`,
  interestTopic: "Interés: lo que cuesta deber",
  interestMeaning: "El interés es lo que cobra quien te presta; no baja la deuda, es el precio de tenerla",
  interestExample: (debt, owed, perMonth) => `En ${debt} debes ${owed} y cada mes se van cerca de ${perMonth} solo en intereses`,
  cushionTopic: "Colchón para imprevistos",
  cushionMeaning: "Es plata guardada para cuando algo se daña o no llega el sueldo, y así no tener que endeudarse",
  cushionExample: (covers, goal) => `Hoy sus ahorros cubren ${covers} de gastos y la meta es ${goal}`,
  budgetTopic: "Presupuesto: decidir antes de gastar",
  budgetMeaning: "Es ponerle un tope a cada gasto antes de empezar el mes, para no enterarse al final de que no alcanzó",
  budgetExample: (category, spent) => `Por ejemplo, en ${category} van ${spent} este mes`,
  budgetNoDataExample: "Por ejemplo, decidir hoy cuánto va a ser para mercado",
};

const en: AiPhrases = {
  language: "English, plain and friendly, addressing the reader as \"you\"",
  debtName: (i, kind) => `Debt ${i} (${kind})`,
  ownCategory: (i) => `Own category ${i}`,
  months: (n) => (n === "1" ? "1 month" : `${n} months`),
  days: (n) => (n === 1 ? "1 day" : `${n} days`),
  yearly: (rate, effective) => `${rate} ${effective ? "effective annual" : "a year"}`,
  spentMore: (amount) => `${amount} more has gone out than has come in`,
  keptSome: (amount) => `${amount} of what came in has not been spent`,
  noIncome: (amount) => `No money has come in yet and ${amount} has been spent`,
  alreadyAboveUsual: (usual) => `already past a normal whole month (about ${usual})`,
  unusual: "you hardly spent on this before",
  percentMore: (pct, usual) => `${pct} more than usual (about ${usual} a month)`,
  percentLess: (pct, usual) => `${pct} less than usual (about ${usual} a month)`,
  doubleOrMore: (usual) => `more than double the usual (about ${usual} a month)`,
  muchMore: (usual) => `a lot more than usual (about ${usual} a month)`,
  muchLess: (usual) => `a lot less than usual (about ${usual} a month)`,
  sameAsLast: "about the same as the period before",
  moreThanLast: (pct) => `${pct} more than the period before`,
  lessThanLast: (pct) => `${pct} less than the period before`,
  muchMoreThanLast: "more than double the period before",
  noBudgetsNote: "The free figure does not set aside food, transport or other day-to-day spending yet, because there are no budgets",
  coverGap: (amount, date) => `Before ${date}, find or free up ${amount}: put off what is not urgent and see which payment you can move without a fee`,
  payOnTimeNoExtra: (amount, debt) => `Pay the ${amount} instalment of ${debt} on time and pay nothing on top for now`,
  payOnTime: (amount, debt) => `Pay the ${amount} instalment of ${debt} on time`,
  cardMinimum: (debt) => `Check the statement of ${debt} and pay at least the minimum before the due date`,
  pause: (category, date) => `Spend nothing more on ${category} until ${date}`,
  extraDebt: (amount, debt, date) => `Before ${date}, pay ${amount} extra on ${debt}, your most expensive debt; first ask whether paying early costs anything`,
  cushion: (amount, date) => `Before ${date}, put ${amount} in a separate account, only for surprises`,
  overCategory: (category, amount) => `You went ${amount} over budget on ${category}: next month check every week where you are`,
  cutBack: (amount) => `Next month spend at least ${amount} less, so that no more goes out than comes in`,
  setBudgets: "Set budgets in Arca for food, transport and other day-to-day spending, to know what is really free",
  setPayday: "Tell Arca when your salary arrives, to see what is free until then",
  addData: "Record your spending or import your bank statement; with more data the advice gets more useful",
  checkCharges: (n) => `Check ${n === 1 ? "the unusual charge" : `the ${n} unusual charges`} in Arca and dispute what you do not recognise`,
  spendPerDay: (perDay, days) => `Spend at most ${perDay} a day for the ${days} left`,
  categorise: (n, amount) => `Give a category to ${n === 1 ? "1 transaction" : `${n} transactions`} without one, ${amount} in total, to see where it goes`,
  littleData: "There is still very little data this month to draw conclusions",
  noteOver: (category, spent, over) => `${category} is at ${spent}, ${over} over budget`,
  noteCompared: (category, comparison) => `${category}: ${comparison}`,
  noteCushion: (covers, goal) => `Your savings cover ${covers} of spending and the goal is ${goal}`,
  noteBiggest: (category, spent) => `Most money has gone on ${category}: ${spent}`,
  cashFlowTopic: "Making the money last until payday",
  cashFlowMeaning: "Earning enough is one thing, having the money when a payment is due is another",
  cashFlowExample: (amount, date) => `Today ${amount} is missing to reach ${date}`,
  interestTopic: "Interest: what owing costs",
  interestMeaning: "Interest is what the lender charges; it does not shrink the debt, it is the price of having it",
  interestExample: (debt, owed, perMonth) => `You owe ${owed} on ${debt}, and about ${perMonth} a month goes on interest alone`,
  cushionTopic: "A cushion for surprises",
  cushionMeaning: "Money kept for when something breaks or pay does not arrive, so you need not borrow",
  cushionExample: (covers, goal) => `Today your savings cover ${covers} of spending and the goal is ${goal}`,
  budgetTopic: "Budget: decide before spending",
  budgetMeaning: "It means capping each kind of spending before the month starts, so the end holds no surprise",
  budgetExample: (category, spent) => `For example, ${category} is at ${spent} this month`,
  budgetNoDataExample: "For example, deciding today how much goes on food",
};

const nl: AiPhrases = {
  language: 'Dutch, plain and friendly, informal "je"',
  debtName: (i, kind) => `Schuld ${i} (${kind === "loan" ? "lening" : "creditcard"})`,
  ownCategory: (i) => `Eigen categorie ${i}`,
  months: (n) => (n === "1" ? "1 maand" : `${n} maanden`),
  days: (n) => (n === 1 ? "1 dag" : `${n} dagen`),
  yearly: (rate, effective) => `${rate} ${effective ? "effectief per jaar" : "per jaar"}`,
  spentMore: (amount) => `Er is ${amount} meer uitgegaan dan binnengekomen`,
  keptSome: (amount) => `Van wat binnenkwam is ${amount} nog niet uitgegeven`,
  noIncome: (amount) => `Er is nog geen geld binnengekomen en er is al ${amount} uitgegeven`,
  alreadyAboveUsual: (usual) => `nu al meer dan in een hele gewone maand (ongeveer ${usual})`,
  unusual: "hier gaf je eerder bijna niets aan uit",
  percentMore: (pct, usual) => `${pct} meer dan gewoonlijk (ongeveer ${usual} per maand)`,
  percentLess: (pct, usual) => `${pct} minder dan gewoonlijk (ongeveer ${usual} per maand)`,
  doubleOrMore: (usual) => `meer dan het dubbele van gewoonlijk (ongeveer ${usual} per maand)`,
  muchMore: (usual) => `veel meer dan gewoonlijk (ongeveer ${usual} per maand)`,
  muchLess: (usual) => `veel minder dan gewoonlijk (ongeveer ${usual} per maand)`,
  sameAsLast: "ongeveer gelijk aan de periode ervoor",
  moreThanLast: (pct) => `${pct} meer dan de periode ervoor`,
  lessThanLast: (pct) => `${pct} minder dan de periode ervoor`,
  muchMoreThanLast: "meer dan het dubbele van de periode ervoor",
  noBudgetsNote: "Het vrije bedrag houdt nog geen rekening met boodschappen, vervoer en andere dagelijkse uitgaven, omdat er geen budgetten zijn",
  coverGap: (amount, date) => `Zorg vóór ${date} voor ${amount}: stel uit wat niet dringend is en kijk welke betaling je kosteloos kunt verschuiven`,
  payOnTimeNoExtra: (amount, debt) => `Betaal de termijn van ${amount} voor ${debt} op tijd en betaal nu niets extra's`,
  payOnTime: (amount, debt) => `Betaal de termijn van ${amount} voor ${debt} op tijd`,
  cardMinimum: (debt) => `Controleer het overzicht van ${debt} en betaal vóór de vervaldatum ten minste het minimum`,
  pause: (category, date) => `Geef tot ${date} niets meer uit aan ${category}`,
  extraDebt: (amount, debt, date) => `Los vóór ${date} ${amount} extra af op ${debt}, je duurste schuld; vraag eerst of dat iets kost`,
  cushion: (amount, date) => `Zet vóór ${date} ${amount} op een aparte rekening, alleen voor onverwachte kosten`,
  overCategory: (category, amount) => `Bij ${category} zat je ${amount} boven je budget: kijk volgende maand elke week waar je staat`,
  cutBack: (amount) => `Geef volgende maand ten minste ${amount} minder uit, zodat er niet meer uitgaat dan binnenkomt`,
  setBudgets: "Stel in Arca budgetten in voor boodschappen, vervoer en andere dagelijkse uitgaven, dan weet je wat echt vrij is",
  setPayday: "Geef in Arca aan wanneer je salaris komt, dan zie je wat tot dan vrij is",
  addData: "Voeg je uitgaven toe of importeer je bankafschrift; met meer gegevens wordt het advies nuttiger",
  checkCharges: (n) => `Controleer in Arca ${n === 1 ? "de ongewone afschrijving" : `de ${n} ongewone afschrijvingen`} en betwist wat je niet herkent`,
  spendPerDay: (perDay, days) => `Geef de resterende ${days} hooguit ${perDay} per dag uit`,
  categorise: (n, amount) => `Geef ${n === 1 ? "1 transactie" : `${n} transacties`} zonder categorie (samen ${amount}) een categorie, dan zie je waar het heen gaat`,
  littleData: "Er zijn deze maand nog heel weinig gegevens om conclusies te trekken",
  noteOver: (category, spent, over) => `${category} staat op ${spent}, ${over} boven het budget`,
  noteCompared: (category, comparison) => `${category}: ${comparison}`,
  noteCushion: (covers, goal) => `Je spaargeld dekt ${covers} aan uitgaven en het doel is ${goal}`,
  noteBiggest: (category, spent) => `Het meeste geld ging naar ${category}: ${spent}`,
  cashFlowTopic: "Uitkomen tot de volgende betaaldag",
  cashFlowMeaning: "Genoeg verdienen is iets anders dan het geld hebben als je moet betalen",
  cashFlowExample: (amount, date) => `Nu komt er ${amount} tekort tot ${date}`,
  interestTopic: "Rente: wat schuld kost",
  interestMeaning: "Rente is wat de geldverstrekker rekent; de schuld wordt er niet kleiner van",
  interestExample: (debt, owed, perMonth) => `Op ${debt} staat ${owed} open en elke maand gaat ongeveer ${perMonth} alleen aan rente op`,
  cushionTopic: "Buffer voor tegenvallers",
  cushionMeaning: "Geld voor als iets kapotgaat of het salaris niet komt, zodat je niet hoeft te lenen",
  cushionExample: (covers, goal) => `Je spaargeld dekt nu ${covers} aan uitgaven en het doel is ${goal}`,
  budgetTopic: "Budget: beslissen vóór je uitgeeft",
  budgetMeaning: "Je zet vóór de maand begint een grens op elke soort uitgave, zodat het einde niet verrast",
  budgetExample: (category, spent) => `Bij ${category} staat deze maand bijvoorbeeld ${spent}`,
  budgetNoDataExample: "Beslis bijvoorbeeld vandaag hoeveel naar boodschappen gaat",
};

export function aiPhrases(locale: string): AiPhrases {
  return locale === "es" ? es : locale === "nl" ? nl : en;
}
