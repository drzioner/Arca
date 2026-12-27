// Default categories seeded from this file on the FIRST RUN only (a brand-new database,
// see src/lib/config-sync.ts and src/db/create-schema.ts) and by Settings › Categories ›
// reset to defaults. After that the categories are user-owned: they can be freely edited
// or deleted from the UI, and nothing here is ever re-added: a default the user deleted
// stays deleted across updates and restarts. An entry added in a later release reaches
// existing databases once, when it is listed in DEFAULT_CATEGORY_BATCHES (see
// src/lib/default-categories-upgrade.ts); new matching patterns on an existing entry only
// reach new installs and resets.
//
// `key` is the stable identity of an entry (stored as categories.config_key) — never
// change it once set. Everything else (including `name`) can be edited freely.
//
// `name` is the English name, `nameNl` the Dutch one and `nameEs` the Spanish
// (Colombian) one. The seed writes English; once a language is chosen (Settings ›
// Language, the onboarding), every default the user hasn't renamed takes that language's
// name — see localizeDefaultCategories in src/lib/config-sync.ts. Keep each name unique
// within its kind in every language.
//
// `matchingPatterns` auto-categorizes transactions whose description matches any of
// the listed patterns (case-insensitive), the same way a user-created category rule
// would — list as many as you need. Each entry is either:
//   - a plain string  → "contains" match, either direction, e.g. "Monuta"
//   - an object        → { pattern, match?, direction? } for finer control:
//       match:     "contains" (default) | "word" (whole word) | "exact"
//       direction: omit for both, or "income" | "expense" to restrict by sign
//   e.g. { pattern: "ALBERT HEIJN", match: "word", direction: "expense" }
// These patterns are seeded as category rules when the category is first created
// (see the seed-once model in src/lib/config-sync.ts); afterwards they're editable
// from the UI like any other rule.
//
// `icon` accepts any icon name from @tabler/icons-react as a string — no import
// needed, e.g. "IconBriefcase" or the solid variant "IconBriefcaseFilled".
// Browse names at https://tabler.io/icons (PascalCase with "Icon" prefix).
//
// Categories come in two levels: groups and the categories inside them. An entry
// without `parentKey` is a group (Housing, Transportation…): it can't be picked on a
// transaction, it adds up everything inside it. An entry with `parentKey` is a
// category in the group whose `key` it names. A `parentKey` that points at an entry
// which itself has a `parentKey` is ignored by the sync (logged, not applied).
//
// `kind` marks what the money is: "income" or "savings" (spending when left out). A
// category without its own `kind` takes its group's.
//
// `budgetType` is the part of the budget the money counts to, by its English name; the
// database stores the key in DEFAULT_BUDGET_PARTS (see defaultBudgetPart).
export type MatchType = "contains" | "word" | "exact";
export type MatchDirection = "income" | "expense";

/** A matching rule: a bare string (contains / any direction) or an object for finer control. */
export type MatchingPattern =
  | string
  | { pattern: string; match?: MatchType; direction?: MatchDirection };

export interface NormalizedPattern {
  pattern: string;
  match: MatchType;
  direction: MatchDirection | null;
}

/**
 * Short patterns default to "word" instead of "contains": a 2–5 character pattern
 * ("MBO", "NS", "Spa") hits inside unrelated words far more often than it helps —
 * "MBO" matched every "Jumbo" transaction into Education. Anything longer keeps the
 * "contains" default so it still matches inside concatenated descriptions. Override
 * either way with the object form.
 */
export const SHORT_PATTERN_MAX_LENGTH = 5;

/** Expands a MatchingPattern to its explicit form, applying defaults (see SHORT_PATTERN_MAX_LENGTH). */
export function normalizeMatchingPattern(entry: MatchingPattern): NormalizedPattern {
  const pattern = typeof entry === "string" ? entry : entry.pattern;
  const fallback: MatchType = pattern.trim().length <= SHORT_PATTERN_MAX_LENGTH ? "word" : "contains";
  if (typeof entry === "string") return { pattern, match: fallback, direction: null };
  return { pattern, match: entry.match ?? fallback, direction: entry.direction ?? null };
}

/** The budget parts by the names this file uses → the keys stored in the database
 *  (BUDGET_PARTS in src/lib/budget-parts.ts). */
export const DEFAULT_BUDGET_PARTS = { Needs: "nodig", Commitments: "schulden", Wants: "willen", Savings: "sparen" } as const;

export interface DefaultCategory {
  key: string;
  /** English name (what the seed writes). */
  name: string;
  /** Dutch name. */
  nameNl: string;
  /** Colombian Spanish name. */
  nameEs: string;
  budgetType: keyof typeof DEFAULT_BUDGET_PARTS;
  color: string | null;
  icon: string | null;
  matchingPatterns?: MatchingPattern[];
  parentKey?: string;
  kind?: "income" | "savings";
}

/** The budget part of a default entry, as the database stores it. */
export function defaultBudgetPart(def: DefaultCategory) {
  return DEFAULT_BUDGET_PARTS[def.budgetType];
}

/** What a default entry's money counts as: its own kind, else its group's. */
export function defaultCategoryKind(def: DefaultCategory, all: DefaultCategory[] = DEFAULT_CATEGORIES): string {
  if (def.kind) return def.kind;
  const group = def.parentKey ? all.find((d) => d.key === def.parentKey) : undefined;
  return group?.kind ?? "";
}

/**
 * Entries added after the first releases for Colombian households: everyday items the
 * original set had no place for (rent above all). They seed like every other entry on a
 * first run and reach existing databases once (DEFAULT_CATEGORY_BATCHES). `key`s here are
 * set once and never reused; patterns for Colombian merchants on an existing key live
 * inside DEFAULT_CATEGORIES below, because existing databases only ever gain new keys (a
 * pattern edit would touch categories the user may have altered).
 */
export const COLOMBIA_DEFAULT_CATEGORIES: DefaultCategory[] = [
  // Housing
  {
    key: "Rent",
    name: "Rent",
    nameNl: "Huur",
    nameEs: "Arriendo",
    budgetType: "Needs",
    color: "#489bd8",
    icon: "IconKeyFilled",
    parentKey: "Housing",
    matchingPatterns: [
      "arriendo",
      "arrendamiento"
    ]
  },
  {
    key: "Building administration",
    name: "Building administration",
    nameNl: "Administratie",
    nameEs: "Administración",
    budgetType: "Needs",
    color: "#489bd8",
    icon: "IconBuildingCommunity",
    parentKey: "Housing",
    matchingPatterns: [
      "cuota de administracion",
      { pattern: "administracion", match: "word" }
    ]
  },
  {
    key: "Home repairs",
    name: "Home repairs",
    nameNl: "Huishoudelijke reparaties",
    nameEs: "Reparaciones del hogar",
    budgetType: "Needs",
    color: "#489bd8",
    icon: "IconTool",
    parentKey: "Housing",
    matchingPatterns: [
      "ferreteria"
    ]
  },

  // Subscriptions
  {
    key: "Music",
    name: "Music",
    nameNl: "Muziek",
    nameEs: "Música",
    budgetType: "Wants",
    color: "#6e88eb",
    icon: "IconMusic",
    parentKey: "Subscriptions",
    matchingPatterns: [
      // Spotify and Apple Music already match Streaming Services (an earlier entry);
      // these are the music services nothing claims yet.
      "youtube music",
      "deezer",
      "tidal",
      "amazon music"
    ]
  },
  {
    key: "Cloud storage",
    name: "Cloud storage",
    nameNl: "Cloudopslag",
    nameEs: "Almacenamiento en la nube",
    budgetType: "Wants",
    color: "#6e88eb",
    icon: "IconCloudComputingFilled",
    parentKey: "Subscriptions",
    matchingPatterns: [
      // Dropbox already matches Apps & Software (an earlier entry).
      "icloud",
      "onedrive",
      "google one",
      "google drive",
      "mega.nz"
    ]
  },
  {
    key: "Memberships",
    name: "Memberships",
    nameNl: "Lidmaatschappen",
    nameEs: "Membresías",
    budgetType: "Wants",
    color: "#6e88eb",
    icon: "IconIdFilled",
    parentKey: "Subscriptions",
    matchingPatterns: [
      // Gyms (Smart Fit, Bodytech) belong to the gym category under Health.
      "membresia",
      "membresía"
    ]
  },

  // Finance
  {
    key: "Account maintenance fee",
    name: "Account maintenance fee",
    nameNl: "Rekeningkosten",
    nameEs: "Cuota de manejo",
    budgetType: "Needs",
    color: "#15c556",
    icon: "IconWallet",
    parentKey: "Finance",
    matchingPatterns: [
      "cuota de manejo",
      "manejo de cuenta"
    ]
  },
  {
    key: "4x1000 tax",
    name: "4x1000 tax",
    nameNl: "Belasting 4x1000",
    nameEs: "Impuesto 4x1000",
    budgetType: "Needs",
    color: "#15c556",
    icon: "IconReceiptDollarFilled",
    parentKey: "Finance",
    matchingPatterns: [
      "4x1000",
      "gravamen"
    ]
  },
  {
    key: "Insurance",
    name: "Insurance",
    nameNl: "Verzekeringen",
    nameEs: "Seguros",
    budgetType: "Needs",
    color: "#15c556",
    icon: "IconShieldCheckFilled",
    parentKey: "Finance",
    matchingPatterns: [
      // Colombian insurers whose name alone is unambiguous. A bare "sura" would pull
      // "SOAT SURA" away from SOAT & vehicle inspection, so only the full phrase matches.
      "aseguradora",
      "seguros bolivar",
      "seguros sura",
      "mapfre"
    ]
  },

  // Transportation
  {
    key: "Taxi & ride apps",
    name: "Taxi & ride apps",
    nameNl: "Taxi en ritapps",
    nameEs: "Taxi y apps de transporte",
    budgetType: "Needs",
    color: "#21cabe",
    icon: "IconCarFilled",
    parentKey: "Transportation",
    matchingPatterns: [
      // "Uber Eats" is already matched by Food Delivery, an earlier entry, in both a
      // fresh seed and an existing database's rule order.
      "uber",
      "didi",
      "cabify",
      "indriver",
      { pattern: "taxi", match: "word" }
    ]
  },
  {
    key: "SOAT & vehicle inspection",
    name: "SOAT & vehicle inspection",
    nameNl: "SOAT en keuring",
    nameEs: "SOAT y tecnomecánica",
    budgetType: "Needs",
    color: "#21cabe",
    icon: "IconCertificate",
    parentKey: "Transportation",
    matchingPatterns: [
      "soat",
      "tecnomecanica"
    ]
  },
  {
    key: "Tolls",
    name: "Tolls",
    nameNl: "Tolwegen",
    nameEs: "Peajes",
    budgetType: "Needs",
    color: "#21cabe",
    icon: "IconRoad",
    parentKey: "Transportation",
    matchingPatterns: [
      "peaje",
      "telepeaje"
    ]
  },

  // Food & Dining
  {
    key: "Corner shop & bakery",
    name: "Corner shop & bakery",
    nameNl: "Winkel en bakkerij",
    nameEs: "Tienda y panadería",
    budgetType: "Needs",
    color: "#ef5b3f",
    icon: "IconBreadFilled",
    parentKey: "Food & Dining",
    matchingPatterns: [
      // Whole-word "tienda" so a chain like "TIENDAS D1" (Groceries) is never taken.
      "panaderia",
      "dulceria",
      "pasteleria",
      { pattern: "tienda", match: "word" }
    ]
  },
  {
    key: "Cafés",
    name: "Cafés",
    nameNl: "Cafés",
    nameEs: "Cafés",
    budgetType: "Wants",
    color: "#ef5b3f",
    icon: "IconMugFilled",
    parentKey: "Food & Dining",
    matchingPatterns: [
      // Not a bare "cafe": Restaurants & Bars (an earlier entry) claims that, and a
      // "CAFETERIA" is a restaurant, not a coffee purchase.
      "juan valdez",
      "tostao"
    ]
  },

  // Other
  {
    key: "Donations & tithe",
    name: "Donations & tithe",
    nameNl: "Donaties en tiende",
    nameEs: "Donaciones y diezmo",
    budgetType: "Wants",
    color: "#8a8a96",
    icon: "IconGiftFilled",
    parentKey: "Other",
    matchingPatterns: [
      "donacion",
      "diezmo",
      "iglesia"
    ]
  },
];

/** The group of the generic personal-money categories (see defaultCategoriesFor). */
const PERSONAL_MONEY_KEY = "Personal money";

/**
 * The groups that came with the four-part budget: debts (the commitments part), family
 * support, and each partner's own money.
 */
export const BUDGET_GROUP_CATEGORIES: DefaultCategory[] = [
  // Debts: everything here is a commitment. Loans joined it from Finance.
  { key: "Debts", name: "Debts", nameNl: "Schulden", nameEs: "Deudas", budgetType: "Commitments", color: "#b4534b", icon: "IconScaleFilled" },
  {
    key: "Mortgage payment",
    name: "Mortgage payment",
    nameNl: "Hypotheek",
    nameEs: "Cuota de vivienda",
    budgetType: "Commitments",
    color: "#b4534b",
    icon: "IconBuildingBank",
    parentKey: "Debts",
    matchingPatterns: [
      "credito hipotecario",
      "hipoteca",
      "cuota de vivienda"
    ]
  },
  // Only an overdue balance or instalments: what was bought with the card keeps its own
  // category, and paying the month's statement in full is a transfer. Nothing in a bank's
  // description tells those apart, so this one has no matching patterns.
  {
    key: "Credit cards",
    name: "Credit cards",
    nameNl: "Creditcards",
    nameEs: "Tarjetas de crédito",
    budgetType: "Commitments",
    color: "#b4534b",
    icon: "IconCreditCardFilled",
    parentKey: "Debts"
  },
  {
    key: "Interest",
    name: "Interest",
    nameNl: "Rente",
    nameEs: "Intereses",
    budgetType: "Commitments",
    color: "#b4534b",
    icon: "IconDiscountFilled",
    parentKey: "Debts",
    matchingPatterns: [
      // Only interest paid: a savings account's interest comes in under the same word.
      { pattern: "intereses", direction: "expense" },
      { pattern: "interes", match: "word", direction: "expense" }
    ]
  },

  // Family support
  { key: "Family support", name: "Family support", nameNl: "Familieondersteuning", nameEs: "Apoyo familiar", budgetType: "Needs", color: "#e58a3c", icon: "IconLifebuoyFilled" },
  {
    key: "Other family support",
    name: "Other family support",
    nameNl: "Overige familieondersteuning",
    nameEs: "Otro apoyo familiar",
    budgetType: "Needs",
    color: "#e58a3c",
    icon: "IconLifebuoyFilled",
    parentKey: "Family support",
    matchingPatterns: [
      { pattern: "efecty", direction: "expense" },
      { pattern: "giro", match: "word", direction: "expense" },
      { pattern: "apoyo", match: "word", direction: "expense" }
    ]
  },

  // Personal money: what each partner spends without accounting for it.
  { key: PERSONAL_MONEY_KEY, name: "Personal money", nameNl: "Persoonlijk geld", nameEs: "Dinero personal", budgetType: "Wants", color: "#5aa9a2", icon: "IconUserFilled" },
  {
    key: "Personal money 1",
    name: "Personal money 1",
    nameNl: "Persoonlijk geld 1",
    nameEs: "Dinero personal 1",
    budgetType: "Wants",
    color: "#5aa9a2",
    icon: "IconUserFilled",
    parentKey: PERSONAL_MONEY_KEY
  },
  {
    key: "Personal money 2",
    name: "Personal money 2",
    nameNl: "Persoonlijk geld 2",
    nameEs: "Dinero personal 2",
    budgetType: "Wants",
    color: "#5aa9a2",
    icon: "IconUserFilled",
    parentKey: PERSONAL_MONEY_KEY
  },
];

/**
 * Everyday categories the original set left out. "Salidas y planes" is not here: the
 * Entertainment group already covers it with Events, Hobbies and Cinema. The gym is the
 * Health default "Sport", renamed to "Gimnasio y deporte" in the upgrade.
 */
export const EVERYDAY_DEFAULT_CATEGORIES: DefaultCategory[] = [
  // Food & Dining
  {
    key: "Ice cream & desserts",
    name: "Ice cream & desserts",
    nameNl: "IJs en desserts",
    nameEs: "Heladerías y postres",
    budgetType: "Wants",
    color: "#ef5b3f",
    icon: "IconIceCream",
    parentKey: "Food & Dining",
    matchingPatterns: [
      { pattern: "Popsy", direction: "expense" },
      { pattern: "Crem Helado", direction: "expense" },
      { pattern: "Heladeria", direction: "expense" },
      { pattern: "Ice cream", direction: "expense" },
      { pattern: "Dairy Queen", direction: "expense" },
      { pattern: "Desserts", direction: "expense" },
      { pattern: "Postres", direction: "expense" }
    ]
  },
  {
    key: "Fast food",
    name: "Fast food",
    nameNl: "Fastfood",
    nameEs: "Comida rápida",
    budgetType: "Wants",
    color: "#ef5b3f",
    icon: "IconBurger",
    parentKey: "Food & Dining",
    matchingPatterns: [
      { pattern: "McDonald", direction: "expense" },
      { pattern: "Burger King", direction: "expense" },
      { pattern: "KFC", direction: "expense" },
      { pattern: "Subway", direction: "expense" },
      { pattern: "Domino", direction: "expense" },
      { pattern: "Papa John", direction: "expense" },
      { pattern: "Little Caesars", direction: "expense" },
      { pattern: "Wendys", direction: "expense" },
      { pattern: "Taco Bell", direction: "expense" },
      { pattern: "El Corral", direction: "expense" },
      { pattern: "Frisby", direction: "expense" },
      { pattern: "Kokoriko", direction: "expense" },
      { pattern: "Mostaza", direction: "expense" },
      { pattern: "Sarku", direction: "expense" }
    ]
  },
  {
    key: "Liquor",
    name: "Liquor",
    nameNl: "Sterke drank",
    nameEs: "Licores",
    budgetType: "Wants",
    color: "#ef5b3f",
    icon: "IconBottleFilled",
    parentKey: "Food & Dining",
    matchingPatterns: [
      { pattern: "Licorera", direction: "expense" },
      { pattern: "Licores", direction: "expense" },
      { pattern: "Cerveza", direction: "expense" },
      { pattern: "Aguardiente", direction: "expense" },
      { pattern: "beer", match: "word", direction: "expense" },
      { pattern: "wine", match: "word", direction: "expense" },
      { pattern: "Liquor", direction: "expense" }
    ]
  },
  // Shopping
  {
    key: "Online shopping",
    name: "Online shopping",
    nameNl: "Online winkelen",
    nameEs: "Compras en línea",
    budgetType: "Wants",
    color: "#9c8bf4",
    icon: "IconShoppingBag",
    parentKey: "Shopping",
    matchingPatterns: [
      { pattern: "AliExpress", direction: "expense" },
      { pattern: "Ali Express", direction: "expense" },
      { pattern: "Amazon", direction: "expense" },
      { pattern: "Temu", direction: "expense" },
      { pattern: "Mercado Libre", direction: "expense" },
      { pattern: "MercadoLibre", direction: "expense" }
    ]
  },
  {
    key: "Stationery & books",
    name: "Stationery & books",
    nameNl: "Papierwaren en boekhandel",
    nameEs: "Papelería y librería",
    budgetType: "Wants",
    color: "#9c8bf4",
    icon: "IconBookFilled",
    parentKey: "Shopping",
    matchingPatterns: [
      { pattern: "Papeleria", direction: "expense" },
      { pattern: "Libreria", direction: "expense" },
      { pattern: "Libreria Panamericana", direction: "expense" },
      { pattern: "Libreria Lerner", direction: "expense" },
      { pattern: "Bookstore", direction: "expense" },
      { pattern: "Stationery", direction: "expense" }
    ]
  },
  // Finance
  {
    key: "Shipping & errands",
    name: "Shipping & errands",
    nameNl: "Verzending en administratie",
    nameEs: "Envíos y trámites",
    budgetType: "Needs",
    color: "#15c556",
    icon: "IconTruckDelivery",
    parentKey: "Finance",
    matchingPatterns: [
      { pattern: "Servientrega", direction: "expense" },
      { pattern: "Coordinadora", direction: "expense" },
      { pattern: "Interrapidisimo", direction: "expense" },
      { pattern: "Deprisa", direction: "expense" },
      { pattern: "DHL", direction: "expense" },
      { pattern: "FedEx", direction: "expense" },
      { pattern: "UPS", match: "word", direction: "expense" },
      { pattern: "TCC", match: "word", direction: "expense" },
      { pattern: "Mensajeria", direction: "expense" },
      { pattern: "Encomienda", direction: "expense" },
      { pattern: "Notaria", direction: "expense" },
      { pattern: "Camara de Comercio", direction: "expense" },
      { pattern: "Tramite", direction: "expense" },
      { pattern: "Pasaporte", direction: "expense" }
    ]
  },
  // Income
  {
    key: "Interest & returns",
    name: "Interest & returns",
    nameNl: "Rente en rendementen",
    nameEs: "Intereses y rendimientos",
    budgetType: "Wants",
    color: "#15cf85",
    icon: "IconPercentage",
    parentKey: "Income",
    matchingPatterns: [
      { pattern: "ABONO INTERESES AHORROS", direction: "income" },
      { pattern: "abono intereses", direction: "income" },
      { pattern: "intereses ahorros", direction: "income" },
      { pattern: "intereses ganados", direction: "income" },
      { pattern: "rendimientos", direction: "income" },
      { pattern: "rendimiento financiero", direction: "income" }
    ]
  },
];

/**
 * Default categories for money given to or received from friends and family (never
 * mixed with salary or loans). No matching patterns: bank text rarely tells a gift
 * apart from a loan or a shared expense, so the owner chooses.
 */
export const PEOPLE_MONEY_DEFAULT_CATEGORIES: DefaultCategory[] = [
  {
    key: "Support for friends",
    name: "Support for friends",
    nameNl: "Steun aan vrienden",
    nameEs: "Apoyo a amigos",
    budgetType: "Wants",
    color: "#e58a3c",
    icon: "IconUsers",
    parentKey: "Family support",
  },
  {
    key: "Gifts & support received",
    name: "Gifts & support received",
    nameNl: "Ontvangen cadeaus en steun",
    nameEs: "Regalos y apoyo recibidos",
    budgetType: "Wants",
    color: "#15cf85",
    icon: "IconGiftFilled",
    parentKey: "Income",
    kind: "income",
  },
];

/**
 * What existing databases gain after their first seed, one time per batch: once its `flag`
 * is an app setting, a batch never runs again, so an entry the user deletes stays deleted.
 * A later release adds a new batch with its own flag; never extend one that shipped.
 */
export const DEFAULT_CATEGORY_BATCHES: { flag: string; entries: DefaultCategory[] }[] = [
  { flag: "colombia_categories_added", entries: COLOMBIA_DEFAULT_CATEGORIES },
  { flag: "budget_group_categories_added", entries: BUDGET_GROUP_CATEGORIES },
  { flag: "everyday_categories_added", entries: EVERYDAY_DEFAULT_CATEGORIES },
  { flag: "people_money_categories_added", entries: PEOPLE_MONEY_DEFAULT_CATEGORIES },
];

export const DEFAULT_CATEGORIES: DefaultCategory[] = [

  { 
  key: "Education", 
  name: "Education",
  nameNl: "Onderwijs",
  nameEs: "Educación",
  budgetType: "Needs", 
  color: "#de3535", 
  icon: "IconSchoolFilled",
  parentKey: "Other",
  matchingPatterns: [
    "DUO",
    "Studielink",
    "CITO",
    "CIBT",
    "LOI",
    "NCOI",
    "NTI",
    "Open Universiteit",
    "Hogeschool",
    "Universiteit",
    "ROC",
    "MBO",
    "Fontys",
    "Hanze",
    "Avans",
    "Inholland",
    "Saxion",
    "Windesheim",
    "Leiden University",
    "TU Delft",
    "Erasmus Universiteit",
    "Universiteit Utrecht",
    "Radboud",
    "Maastricht University"
  ]
},

// Entertainment
{ 
  key: "Entertainment",
  name: "Entertainment",
  nameNl: "Vrije tijd",
  nameEs: "Entretenimiento",
  budgetType: "Wants",
  color: "#de3535",
  icon: "IconDeviceTvFilled"
},

{
  key: "Events",
  name: "Events",
  nameNl: "Evenementen",
  nameEs: "Eventos",
  budgetType: "Wants",
  color: "#de3535",
  icon: "IconRollercoasterFilled",
  parentKey: "Entertainment",
  matchingPatterns: [
    "Eventbrite",
    "Pathe",
    "Pathé",
    "Efteling",
    "Walibi",
    "Toverland",
    "Duinrell",
    "Madurodam",
    "Beekse Bergen",
    "Avonturenpark Hellendoorn",
    "Ticketmaster",
    "TicketSwap"
  ]
},

{ 
  key: "Hobbies",
  name: "Hobbies",
  nameNl: "Hobby's",
  nameEs: "Pasatiempos",
  budgetType: "Wants",
  color: "#de3535",
  icon: "IconBallBowlingFilled",
  parentKey: "Entertainment",
  matchingPatterns: [
    "Hobby",
    "Hobbyshop",
    "Intertoys",
    "Spellenwinkel",
    "Boardgame",
    "Bordspel",
    "Modelbouw"
  ]
},

{
  key: "Cinema",
  name: "Cinema",
  nameNl: "Bioscoop",
  nameEs: "Cine",
  budgetType: "Wants",
  color: "#de3535",
  icon: "IconTicketFilled",
  parentKey: "Entertainment",
  matchingPatterns: [
    "Pathé",
    "Pathe",
    "Vue Cinema",
    "Kinepolis"
  ]
},

{
  key: "Sports & Recreation",
  name: "Sports & Recreation",
  nameNl: "Sport en recreatie",
  nameEs: "Deportes y recreación",
  budgetType: "Wants",
  color: "#de3535",
  icon: "IconTrophyFilled",
  parentKey: "Entertainment",
  matchingPatterns: [
    "Bowling",
    "GlowGolf",
    "Escape Room",
    "Karting"
  ]
},

// Subscriptions
{ key: "Subscriptions", name: "Subscriptions", nameNl: "Abonnementen", nameEs: "Suscripciones", budgetType: "Wants", color: "#6e88eb", icon: "IconHeadphonesFilled" },
{ 
  key: "Streaming Services",
  name: "Streaming Services",
  nameNl: "Streamingdiensten",
  nameEs: "Servicios de streaming",
  budgetType: "Wants",
  color: "#6e88eb",
  icon: "IconVideoFilled",
  parentKey: "Subscriptions",
  matchingPatterns: [
    "Netflix",
    "Disney",
    "Disney+",
    "HBO",
    "Max",
    "Videoland",
    "Viaplay",
    "Spotify",
    "Apple Music",
    "Amazon Prime",
    "Prime Video",
    "NLZIET"
  ]
},

{ 
  key: "Gaming",
  name: "Gaming",
  nameNl: "Gaming",
  nameEs: "Videojuegos",
  budgetType: "Wants",
  color: "#6e88eb",
  icon: "IconDeviceGamepad2Filled",
  parentKey: "Subscriptions",
  matchingPatterns: [
    "Steam",
    "Valve",
    "PlayStation",
    "Sony Interactive",
    "Xbox",
    "Nintendo",
    "Epic Games",
    "Battle.net"
  ]
},

{ 
  key: "Apps & Software",
  name: "Apps & Software",
  nameNl: "Apps en software",
  nameEs: "Apps y software",
  budgetType: "Wants",
  color: "#6e88eb",
  icon: "IconAppsFilled",
  parentKey: "Subscriptions",
  matchingPatterns: [
    "App Store",
    "APPLE.COM/BILL",
    "Google Play",
    "Google*",
    "OpenAI",
    "ChatGPT",
    "Suno",
    "Adobe",
    "Microsoft 365",
    "Dropbox"
  ]
},
// Shopping
{ 
  key: "Shopping",
  name: "Shopping",
  nameNl: "Winkelen",
  nameEs: "Compras",
  budgetType: "Wants",
  color: "#9c8bf4",
  icon: "IconBasketFilled"
},

{ 
  key: "Clothing",
  name: "Clothing",
  nameNl: "Kleding",
  nameEs: "Ropa",
  budgetType: "Wants",
  color: "#9c8bf4",
  icon: "IconShirtFilled",
  parentKey: "Shopping",
  matchingPatterns: [
    "Zalando",
    "About You",
    "H&M",
    "C&A",
    "nike",
    "WE Fashion",
    "Vero Moda",
    "Only",
    "JBC",
    "Bershka",
    "Pull&Bear",
    "Primark",
    "Zara",
    "Foot Locker"
  ]
},

{ 
  key: "Electronics",
  name: "Electronics",
  nameNl: "Elektronica",
  nameEs: "Electrónica",
  budgetType: "Wants",
  color: "#9c8bf4",
  icon: "IconDeviceDesktopFilled",
  parentKey: "Shopping",
  matchingPatterns: [
    "Coolblue",
    "MediaMarkt",
    "Alternate",
    "Azerty",
    "Megekko",
    "Amac",
    "BCC"
  ]
},

{ 
  key: "Home Goods",
  name: "Home Goods",
  nameNl: "Woonartikelen",
  nameEs: "Artículos para el hogar",
  budgetType: "Wants",
  color: "#9c8bf4",
  icon: "IconBedFilled",
  parentKey: "Shopping",
  matchingPatterns: [
    "IKEA",
    "Action",
    "HEMA",
    "Xenos",
    "Blokker",
    "Leen Bakker",
    "Kwantum",
    "Jysk",
    "Praxis",
    "Gamma",
    "Karwei",
    "Hornbach"
  ]
},

{ 
  key: "General Shopping",
  name: "General Shopping",
  nameNl: "Overige aankopen",
  nameEs: "Compras generales",
  budgetType: "Wants",
  color: "#9c8bf4",
  icon: "IconShoppingCartFilled",
  parentKey: "Shopping",
  matchingPatterns: [
    "Bol.com",
    "Wehkamp",
    "Vinted",
    "Marktplaats"
  ]
},
  // Family
  { 
  key: "Family", 
  name: "Family",
  nameNl: "Gezin",
  nameEs: "Familia",
  budgetType: "Needs", 
  color: "#deb435", 
  icon: "IconHomeFilled",
  parentKey: "Other",
  matchingPatterns: [
    "Kinderopvang",
    "KDV",
    "BSO",
    "Buitenschoolse opvang",
    "Gastouder",
    "Peuteropvang",
    "Consultatiebureau",
    "Jeugdzorg",
    "Kinderbijslag",
    "Schoolreis",
    "Ouderbijdrage"
  ]
},

// Finance
{ key: "Finance", name: "Finance", nameNl: "Financiën", nameEs: "Finanzas", budgetType: "Needs", color: "#15c556", icon: "IconCashBanknoteFilled" },

{ 
  key: "Bank Fees", 
  name: "Bank Fees",
  nameNl: "Bankkosten",
  nameEs: "Comisiones bancarias",
  budgetType: "Needs", 
  color: "#15c556", 
  icon: "IconPigFilled",
  parentKey: "Finance",
  matchingPatterns: [
    "ING Bank",
    "ABN AMRO",
    "Rabobank",
    "Bunq",
    "Revolut",
    "Bankkosten",
    "Kosten rekening",
    "Servicekosten",
    "Maandbijdrage"
  ]
},

{ 
  key: "Investments", 
  name: "Investments",
  nameNl: "Beleggingen",
  nameEs: "Inversiones",
  budgetType: "Savings", 
  color: "#15c556", 
  icon: "IconChartAreaLineFilled",
  parentKey: "Finance",
  kind: "savings",
  matchingPatterns: [
    "DEGIRO",
    "Trade Republic",
    "Trading 212",
    "eToro",
    "Interactive Brokers",
    "Bux",
    "Meesman",
    "Brand New Day",
    "Bitvavo",
    "Coinbase",
    "Crypto.com"
  ]
},

{ 
  key: "Pocket money", 
  name: "Pocket money",
  nameNl: "Zakgeld",
  nameEs: "Mesada",
  budgetType: "Wants", 
  color: "#15c556", 
  icon: "IconCashBanknoteFilled", 
  parentKey: "Finance",
  matchingPatterns: [
    "Zakgeld",
    "Pocket money"
  ]
},

{ 
  key: "Savings", 
  name: "Savings",
  nameNl: "Sparen",
  nameEs: "Ahorros",
  budgetType: "Savings", 
  color: "#15c556", 
  icon: "IconPigFilled",
  parentKey: "Finance",
  kind: "savings",
  matchingPatterns: [
    "Spaarrekening",
    "Sparen",
    "Savings",
    "Overboeking spaarrekening"
  ]
},

{ 
  key: "Taxes", 
  name: "Taxes",
  nameNl: "Belastingen",
  nameEs: "Impuestos",
  budgetType: "Needs", 
  color: "#15c556", 
  icon: "IconReceiptEuroFilled", 
  parentKey: "Finance",
  matchingPatterns: [
    "Belastingdienst",
    "Gemeentelijke belasting",
    "Waterschapsbelasting",
    "Rijksbelasting",
    "Inkomstenbelasting",
    "BTW"
  ]
},

// Food & Dining
{ key: "Food & Dining", name: "Food & Dining", nameNl: "Eten en drinken", nameEs: "Comida y bebida", budgetType: "Needs", color: "#ef5b3f", icon: "IconToolsKitchen2Filled" },
{ 
  key: "Groceries",
  name: "Groceries",
  nameNl: "Boodschappen",
  nameEs: "Supermercado",
  budgetType: "Needs",
  color: "#ef5b3f",
  icon: "IconShoppingCartFilled",
  parentKey: "Food & Dining",
  matchingPatterns: [
    "Albert Heijn",
    "AH TO GO",
    "AHOLD",
    "Jumbo",
    "PLUS",
    "Coop",
    "Dirk",
    "DekaMarkt",
    "Lidl",
    "Aldi",
    "Spar",
    "Ekoplaza",
    "Picnic",
    "Crisp",
    "Boni",
    // Colombian supermarkets and discounters. "exito" stays whole-word: it is a
    // normal Spanish word and must not swallow "EXITOSO" or similar. "d1", "ara"
    // and "oxxo" are short enough that only the whole word is safe.
    { pattern: "exito", match: "word" },
    "carulla",
    { pattern: "d1", match: "word" },
    { pattern: "ara", match: "word" },
    "tiendas ara",
    "olimpica",
    "oxxo"
  ]
},

{
  key: "Food Delivery",
  name: "Food Delivery",
  nameNl: "Maaltijdbezorging",
  nameEs: "Domicilios",
  budgetType: "Wants",
  color: "#ef5b3f",
  icon: "IconBowlChopsticksFilled",
  parentKey: "Food & Dining",
  matchingPatterns: [
    "Thuisbezorgd",
    "Takeaway",
    "Uber Eats",
    "Deliveroo",
    "New York Pizza",
    // Rappi's dominant use in Colombia, and its brand is unambiguous.
    "rappi"
  ]
},

{
  key: "Restaurants & Bars",
  name: "Restaurants & Bars",
  nameNl: "Restaurants en cafés",
  nameEs: "Restaurantes y bares",
  budgetType: "Wants",
  color: "#ef5b3f",
  icon: "IconBeerFilled",
  parentKey: "Food & Dining",
  matchingPatterns: [
    "Restaurant",
    "Cafe",
    "Café",
    "Bistro",
    "Eetcafe"
  ]
},
{ 
  key: "Gifts", 
  name: "Gifts",
  nameNl: "Cadeaus",
  nameEs: "Regalos",
  budgetType: "Wants", 
  color: "#4ade35", 
  icon: "IconGiftFilled",
  parentKey: "Other",
  matchingPatterns: [
    "Greetz",
    "Hallmark",
    "Bloomon",
    "Bol.com",
    "Cadeau",
    "Cadeaubon",
    "Giftcard",
    "Gift Card",
    "YourSurprise",
    "Fleurop",
    "Topbloemen"
  ]
},
// Health
{ key: "Health", name: "Health", nameNl: "Gezondheid", nameEs: "Salud", budgetType: "Needs", color: "#90d731", icon: "IconDeviceHeartMonitorFilled" },

{ 
  key: "Doctor Visits", 
  name: "Doctor Visits",
  nameNl: "Huisarts en zorg",
  nameEs: "Visitas médicas",
  budgetType: "Needs", 
  color: "#90d731", 
  icon: "IconFaceMaskFilled", 
  parentKey: "Health",
  matchingPatterns: [
    "Huisarts",
    "Apotheek",
    "Ziekenhuis",
    "UMC",
    "Mediq",
    "Zorggroep",
    "Polikliniek",
    "Specialist",
    "Fysiotherapie",
    "Fysiotherapeut"
  ]
},

{ 
  key: "Health Insurance", 
  name: "Health Insurance",
  nameNl: "Zorgverzekering",
  nameEs: "Seguro de salud",
  budgetType: "Needs", 
  color: "#90d731", 
  icon: "IconShieldCheckFilled", 
  parentKey: "Health",
  matchingPatterns: [
    "Zilveren Kruis",
    "CZ",
    "VGZ",
    "Menzis",
    "DSW",
    "ONVZ",
    "Ditzo",
    "De Friesland",
    "Interpolis",
    "Aevitae"
  ]
},

{ 
  key: "Medication", 
  name: "Medication",
  nameNl: "Medicijnen",
  nameEs: "Medicamentos",
  budgetType: "Needs", 
  color: "#90d731", 
  icon: "IconPillFilled", 
  parentKey: "Health",
  matchingPatterns: [
    "Apotheek",
    "Mediq",
    "Pharmacie",
    "Medicijn",
    "Recept"
  ]
},

{ 
  key: "Dental Care", 
  name: "Dental Care",
  nameNl: "Tandarts",
  nameEs: "Odontología",
  budgetType: "Needs", 
  color: "#90d731", 
  icon: "IconMedicalCrossFilled", 
  parentKey: "Health",
  matchingPatterns: [
    "Tandarts",
    "Tandheelkunde",
    "Dental",
    "Mondzorg",
    "Orthodont"
  ]
},

{
  key: "Eye Care",
  name: "Eye Care",
  nameNl: "Oogzorg",
  nameEs: "Salud visual",
  budgetType: "Needs",
  color: "#90d731",
  icon: "IconEyeglassFilled",
  parentKey: "Health",
  matchingPatterns: [
    "Opticien",
    "Optiek",
    "Specsavers",
    "Pearle",
    "Hans Anders",
    "Eyewish",
    "Eyes and More",
    "Lenzenwinkel"
  ]
},

{ 
  key: "Sport", 
  name: "Gym & sports",
  nameNl: "Gym en sport",
  nameEs: "Gimnasio y deporte",
  budgetType: "Wants", 
  color: "#90d731", 
  icon: "IconBarbellFilled", 
  parentKey: "Health",
  matchingPatterns: [
    "Basic-Fit",
    "SportCity",
    "TrainMore",
    "David Lloyd",
    "OneFit",
    "ClassPass",
    "CrossFit",
    "Zwembad",
    "Fitness",
    "Smart Fit",
    "Bodytech",
    "Gimnasio",
    { pattern: "gym", match: "word" }
  ]
},

{ 
  key: "Life Insurance", 
  name: "Life Insurance",
  nameNl: "Levensverzekering",
  nameEs: "Seguro de vida",
  budgetType: "Needs", 
  color: "#90d731", 
  icon: "IconUmbrellaFilled", 
  parentKey: "Health",
  matchingPatterns: [
    "Levensverzekering",
    "Nationale Nederlanden",
    "NN",
    "Aegon",
    "ASR",
    "Allianz",
    "Achmea"
  ]
},
// Housing
{ key: "Housing", name: "Housing", nameNl: "Wonen", nameEs: "Vivienda", budgetType: "Needs", color: "#489bd8", icon: "IconHome2Filled"},
{
  key: "Utilities",
  name: "Utilities",
  nameNl: "Energie en water",
  nameEs: "Servicios públicos",
  budgetType: "Needs",
  color: "#489bd8",
  icon: "IconBoltFilled",
  parentKey: "Housing",
  matchingPatterns: [
    "Vattenfall",
    "Eneco",
    "Essent",
    "Greenchoice",
    "Oxxio",
    "Budget Energie",
    "Vitens",
    "Waternet",
    "PWN",
    // Colombian utilities: water (Afinia, Acuacar), gas (Surtigas) and the big
    // providers. "epm" is a common abbreviation, so whole-word only.
    "afinia",
    "acuacar",
    "surtigas",
    "codensa",
    { pattern: "epm", match: "word" }
  ]
},

{
  key: "Internet",
  name: "Internet",
  nameNl: "Internet",
  nameEs: "Internet",
  budgetType: "Needs",
  color: "#489bd8",
  icon: "IconCloudFilled",
  parentKey: "Housing",
  matchingPatterns: [
    "KPN",
    "Ziggo",
    "Odido",
    "T-Mobile",
    "Delta",
    "Caiway",
    "Youfone",
    "Freedom Internet"
  ]
},

{
  key: "Phone",
  name: "Phone",
  nameNl: "Telefoon",
  nameEs: "Teléfono",
  budgetType: "Needs",
  color: "#489bd8",
  icon: "IconDeviceMobileFilled",
  parentKey: "Housing",
  matchingPatterns: [
    "KPN Mobiel",
    "Vodafone",
    "Odido",
    "Ben",
    "Simyo",
    "Lebara",
    "Hollandsnieuwe",
    // Colombian telecoms. "claro" is a normal Spanish word, so whole-word only;
    // "etb" is an abbreviation for the same reason.
    { pattern: "claro", match: "word" },
    "tigo",
    "movistar",
    { pattern: "etb", match: "word" }
  ]
},
// Income
{ key: "Income", name: "Income", nameNl: "Inkomsten", nameEs: "Ingresos", budgetType: "Needs", color: "#15cf85", icon: "IconCoinFilled", kind: "income" },

{ 
  key: "Benefits", 
  name: "Benefits",
  nameNl: "Toeslagen en uitkeringen",
  nameEs: "Subsidios y ayudas",
  budgetType: "Wants", 
  color: "#15cf85", 
  icon: "IconSparklesFilled", 
  parentKey: "Income",
  matchingPatterns: [
    { pattern: "UWV", direction: "income" },
    { pattern: "SVB", direction: "income" },
    { pattern: "Kinderbijslag", direction: "income" },
    { pattern: "Toeslag", direction: "income" },
    { pattern: "Belastingdienst", direction: "income" },
    { pattern: "Huurtoeslag", direction: "income" },
    { pattern: "Zorgtoeslag", direction: "income" },
    { pattern: "Kinderopvangtoeslag", direction: "income" }
  ]
},

{ 
  key: "Other Income", 
  name: "Other Income",
  nameNl: "Overige inkomsten",
  nameEs: "Otros ingresos",
  budgetType: "Wants", 
  color: "#15cf85", 
  icon: "IconCashBanknoteFilled", 
  parentKey: "Income",
  matchingPatterns: [
    { pattern: "Marktplaats", direction: "income" },
    { pattern: "Vinted", direction: "income" },
    { pattern: "Verkoop", direction: "income" },
    { pattern: "Freelance", direction: "income" }
  ]
},

{ 
  key: "Refunds", 
  name: "Refunds",
  nameNl: "Restituties",
  nameEs: "Devoluciones",
  budgetType: "Wants", 
  color: "#15cf85", 
  icon: "IconExchangeFilled", 
  parentKey: "Income",
  matchingPatterns: [
    { pattern: "Terugbetaling", direction: "income" },
    { pattern: "Restitutie", direction: "income" },
    { pattern: "Refund", direction: "income" },
    { pattern: "Retour", direction: "income" },
    { pattern: "Credit", direction: "income" }
  ]
},

{ 
  key: "Reimbursement", 
  name: "Reimbursement",
  nameNl: "Terugbetalingen",
  nameEs: "Reembolsos",
  budgetType: "Wants", 
  color: "#15cf85", 
  icon: "IconReplaceFilled", 
  parentKey: "Income",
  matchingPatterns: [
    { pattern: "Tikkie", direction: "income" },
    { pattern: "Betaalverzoek", direction: "income" },
    { pattern: "Terugbetaling", direction: "income" },
    { pattern: "Vergoeding", direction: "income" },
    { pattern: "Declaratie", direction: "income" }
  ]
},

{ 
  key: "Salary", 
  name: "Salary",
  nameNl: "Salaris",
  nameEs: "Salario",
  budgetType: "Wants", 
  color: "#15cf85", 
  icon: "IconCreditCardFilled", 
  parentKey: "Income",
  matchingPatterns: [
    { pattern: "Salaris", direction: "income" },
    { pattern: "Loon", direction: "income" },
    { pattern: "Payroll", direction: "income" },
    { pattern: "Salary", direction: "income" },
    { pattern: "Wage", direction: "income" }
  ]
},

// Loans
{ 
  key: "Loans", 
  name: "Loans",
  nameNl: "Leningen",
  nameEs: "Préstamos",
  budgetType: "Commitments", 
  color: "#b4534b", 
  icon: "IconReportMoneyFilled",
  parentKey: "Debts",
  matchingPatterns: [
    "DUO",
    "Klarna",
    "Santander",
    "Freo",
    "Defam",
    "Lening",
    "Loan"
  ]
},

// Personal Care
{ key: "Personal Care", name: "Personal Care", nameNl: "Verzorging", nameEs: "Cuidado personal", budgetType: "Wants", color: "#faac6c", icon: "IconHeartFilled" },

{ 
  key: "Beauty Services", 
  name: "Beauty Services",
  nameNl: "Kapper en beauty",
  nameEs: "Peluquería y belleza",
  budgetType: "Needs", 
  color: "#faac6c", 
  icon: "IconFlowerFilled", 
  parentKey: "Personal Care",
  matchingPatterns: [
    "Kapper",
    "Hair",
    "Salon",
    "Beautysalon",
    "Schoonheid",
    "Nagel",
    "Nails",
    "Lash"
  ]
},

{ 
  key: "Cosmetics", 
  name: "Cosmetics",
  nameNl: "Cosmetica",
  nameEs: "Cosméticos",
  budgetType: "Wants", 
  color: "#faac6c", 
  icon: "IconDropletFilled", 
  parentKey: "Personal Care",
  matchingPatterns: [
    "Douglas",
    "ICI Paris",
    "Kruidvat",
    "Etos",
    "Rituals",
    "Sephora",
    "Parfum"
  ]
},

{ 
  key: "Massage & Spa", 
  name: "Massage & Spa",
  nameNl: "Massage en wellness",
  nameEs: "Masajes y spa",
  budgetType: "Wants", 
  color: "#faac6c", 
  icon: "IconSparklesFilled", 
  parentKey: "Personal Care",
  matchingPatterns: [
    "Massage",
    "Spa",
    "Wellness",
    "Sauna"
  ]
},

// Pets
{ key: "Pets", name: "Pets", nameNl: "Huisdieren", nameEs: "Mascotas", budgetType: "Needs", color: "#4a35de", icon: "IconPawFilled" },

{ 
  key: "Veterinary", 
  name: "Veterinary",
  nameNl: "Dierenarts",
  nameEs: "Veterinaria",
  budgetType: "Needs", 
  color: "#4a35de", 
  icon: "IconBoneFilled", 
  parentKey: "Pets",
  matchingPatterns: [
    "Dierenarts",
    "Dierenkliniek",
    "AniCura",
    "Evidensia",
    "Medpets",
    "Pets Place"
  ]
},
// Transportation
{ key: "Transportation", name: "Transportation", nameNl: "Vervoer", nameEs: "Transporte", budgetType: "Needs", color: "#21cabe", icon: "IconCarFilled"},
{
  key: "Fuel",
  name: "Fuel",
  nameNl: "Brandstof",
  nameEs: "Combustible",
  budgetType: "Needs",
  color: "#21cabe",
  icon: "IconGasStationFilled",
  parentKey: "Transportation",
  matchingPatterns: [
    "Shell",
    "BP",
    "Esso",
    "TotalEnergies",
    "Tango",
    "TinQ",
    "Avia",
    "Gulf"
  ]
},

{
  key: "Public Transportation",
  name: "Public Transportation",
  nameNl: "Openbaar vervoer",
  nameEs: "Transporte público",
  budgetType: "Needs",
  color: "#21cabe",
  icon: "IconTrainFilled",
  parentKey: "Transportation",
  matchingPatterns: [
    "NS",
    "Nederlandse Spoorwegen",
    "OV-chipkaart",
    "Connexxion",
    "Arriva",
    "GVB",
    "RET",
    "Qbuzz"
  ]
},

{
  key: "Car maintenance",
  name: "Car maintenance",
  nameNl: "Auto-onderhoud",
  nameEs: "Mantenimiento del auto",
  budgetType: "Needs",
  color: "#21cabe",
  icon: "IconEngineFilled",
  parentKey: "Transportation"
},

{
  key: "Parking",
  name: "Parking",
  nameNl: "Parkeren",
  nameEs: "Parqueadero",
  budgetType: "Needs",
  color: "#21cabe",
  icon: "IconParkingCircleFilled",
  parentKey: "Transportation",
  matchingPatterns: [
    "Parkmobile",
    "EasyPark",
    "Yellowbrick",
    "Q-Park",
    "Interparking",
    "P1"
  ]
},
// Travel
{ key: "Travel", name: "Travel", nameNl: "Reizen", nameEs: "Viajes", budgetType: "Wants", color: "#de3575", icon: "IconWorldFilled" },

{ 
  key: "Accommodation", 
  name: "Accommodation",
  nameNl: "Overnachtingen",
  nameEs: "Alojamiento",
  budgetType: "Wants", 
  color: "#de3575", 
  icon: "IconHome2Filled", 
  parentKey: "Travel",
  matchingPatterns: [
    "Booking.com",
    "Booking",
    "Airbnb",
    "Hotels.com",
    "Expedia",
    "Trivago",
    "Belvilla",
    "Center Parcs",
    "Landal",
    "Roompot",
    "Vakantiepark",
    "Hotel",
    "Hostel"
  ]
},

{ 
  key: "Activities", 
  name: "Activities",
  nameNl: "Activiteiten",
  nameEs: "Actividades",
  budgetType: "Wants", 
  color: "#de3575", 
  icon: "IconSpeedboatFilled", 
  parentKey: "Travel",
  matchingPatterns: [
    "GetYourGuide",
    "Viator",
    "Tripadvisor",
    "Tours",
    "Excursie",
    "Safari",
    "Attractie",
    "Museum"
  ]
},

{ 
  key: "Car Rentals", 
  name: "Car Rentals",
  nameNl: "Autohuur",
  nameEs: "Alquiler de carros",
  budgetType: "Wants", 
  color: "#de3575", 
  icon: "IconCaravanFilled", 
  parentKey: "Travel",
  matchingPatterns: [
    "Rentalcars",
    "Sixt",
    "Europcar",
    "Hertz",
    "Avis",
    "Budget",
    "Enterprise",
    "Sunny Cars",
    "Autoverhuur"
  ]
},

{ 
  key: "Flights", 
  name: "Flights",
  nameNl: "Vluchten",
  nameEs: "Vuelos",
  budgetType: "Wants", 
  color: "#de3575", 
  icon: "IconPlaneDepartureFilled", 
  parentKey: "Travel",
  matchingPatterns: [
    "KLM",
    "Transavia",
    "Ryanair",
    "easyJet",
    "Vueling",
    "TUI Fly",
    "Corendon",
    "Lufthansa",
    "Schiphol",
    "Vliegticket",
    "Flight"
  ]
},

{ 
  key: "Travel Insurance", 
  name: "Travel Insurance",
  nameNl: "Reisverzekering",
  nameEs: "Seguro de viaje",
  budgetType: "Wants", 
  color: "#de3575", 
  icon: "IconShieldFilled", 
  parentKey: "Travel",
  matchingPatterns: [
    "Reisverzekering",
    "ANWB",
    "Allianz",
    "Centraal Beheer",
    "Univé",
    "Nationale Nederlanden",
    "Aegon"
  ]
},

  // The group for categories that fit nowhere else.
  { key: "Other", name: "Other", nameNl: "Overig", nameEs: "Otros", budgetType: "Wants", color: "#8a8a96", icon: "IconCategoryFilled" },

  // The entries added later (see DEFAULT_CATEGORY_BATCHES).
  ...COLOMBIA_DEFAULT_CATEGORIES,
  ...BUDGET_GROUP_CATEGORIES,
  ...EVERYDAY_DEFAULT_CATEGORIES,
  ...PEOPLE_MONEY_DEFAULT_CATEGORIES,
];

/**
 * The entries of `entries` this install adds. A household that names its own categories in
 * ARCA_EXTRA_CATEGORIES (src/lib/extra-categories.ts) names its personal money there too,
 * so the numbered placeholders are left out.
 */
export function defaultCategoriesFor(entries: DefaultCategory[] = DEFAULT_CATEGORIES, env: Record<string, string | undefined> = process.env): DefaultCategory[] {
  if (!env.ARCA_EXTRA_CATEGORIES?.trim()) return entries;
  return entries.filter((d) => d.key !== PERSONAL_MONEY_KEY && d.parentKey !== PERSONAL_MONEY_KEY);
}
