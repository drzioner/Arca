-- A database as Arca 1.10.0 left it after its first start: schema, default categories and
-- rules, no household data. Written by that version's own build; don't edit by hand.
CREATE TABLE categories (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      "group"     TEXT    NOT NULL,
      budget_type TEXT,
      color       TEXT, icon TEXT, is_default INTEGER NOT NULL DEFAULT 0, config_key TEXT, parent_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL, exclude_from_spending_row INTEGER NOT NULL DEFAULT 0, is_group INTEGER NOT NULL DEFAULT 0,
      UNIQUE(name, "group")
    );
INSERT INTO categories VALUES(1,'Education','','nodig','#8a8a96','IconSchoolFilled',1,'Education',64,0,0);
INSERT INTO categories VALUES(2,'Entertainment','','willen','#de3535','IconDeviceTvFilled',1,'Entertainment',NULL,0,1);
INSERT INTO categories VALUES(3,'Events','','willen','#de3535','IconRollercoasterFilled',1,'Events',2,0,0);
INSERT INTO categories VALUES(4,'Hobbies','','willen','#de3535','IconBallBowlingFilled',1,'Hobbies',2,0,0);
INSERT INTO categories VALUES(5,'Cinema','','willen','#de3535','IconTicketFilled',1,'Cinema',2,0,0);
INSERT INTO categories VALUES(6,'Sports & Recreation','','willen','#de3535','IconTrophyFilled',1,'Sports & Recreation',2,0,0);
INSERT INTO categories VALUES(7,'Subscriptions','','willen','#6e88eb','IconHeadphonesFilled',1,'Subscriptions',NULL,0,1);
INSERT INTO categories VALUES(8,'Streaming Services','','willen','#6e88eb','IconVideoFilled',1,'Streaming Services',7,0,0);
INSERT INTO categories VALUES(9,'Gaming','','willen','#6e88eb','IconDeviceGamepad2Filled',1,'Gaming',7,0,0);
INSERT INTO categories VALUES(10,'Apps & Software','','willen','#6e88eb','IconAppsFilled',1,'Apps & Software',7,0,0);
INSERT INTO categories VALUES(11,'Shopping','','willen','#9c8bf4','IconBasketFilled',1,'Shopping',NULL,0,1);
INSERT INTO categories VALUES(12,'Clothing','','willen','#9c8bf4','IconShirtFilled',1,'Clothing',11,0,0);
INSERT INTO categories VALUES(13,'Electronics','','willen','#9c8bf4','IconDeviceDesktopFilled',1,'Electronics',11,0,0);
INSERT INTO categories VALUES(14,'Home Goods','','willen','#9c8bf4','IconBedFilled',1,'Home Goods',11,0,0);
INSERT INTO categories VALUES(15,'General Shopping','','willen','#9c8bf4','IconShoppingCartFilled',1,'General Shopping',11,0,0);
INSERT INTO categories VALUES(16,'Family','','nodig','#8a8a96','IconHomeFilled',1,'Family',64,0,0);
INSERT INTO categories VALUES(17,'Finance','','nodig','#15c556','IconCashBanknoteFilled',1,'Finance',NULL,0,1);
INSERT INTO categories VALUES(18,'Bank Fees','','nodig','#15c556','IconPigFilled',1,'Bank Fees',17,0,0);
INSERT INTO categories VALUES(19,'Investments','savings','sparen','#15c556','IconChartAreaLineFilled',1,'Investments',17,0,0);
INSERT INTO categories VALUES(20,'Pocket money','','willen','#15c556','IconCashBanknoteFilled',1,'Pocket money',17,0,0);
INSERT INTO categories VALUES(21,'Savings','savings','sparen','#15c556','IconPigFilled',1,'Savings',17,0,0);
INSERT INTO categories VALUES(22,'Taxes','','nodig','#15c556','IconReceiptEuroFilled',1,'Taxes',17,0,0);
INSERT INTO categories VALUES(23,'Food & Dining','','nodig','#ef5b3f','IconToolsKitchen2Filled',1,'Food & Dining',NULL,0,1);
INSERT INTO categories VALUES(24,'Groceries','','nodig','#ef5b3f','IconShoppingCartFilled',1,'Groceries',23,0,0);
INSERT INTO categories VALUES(25,'Food Delivery','','willen','#ef5b3f','IconBowlChopsticksFilled',1,'Food Delivery',23,0,0);
INSERT INTO categories VALUES(26,'Restaurants & Bars','','willen','#ef5b3f','IconBeerFilled',1,'Restaurants & Bars',23,0,0);
INSERT INTO categories VALUES(27,'Gifts','','willen','#8a8a96','IconGiftFilled',1,'Gifts',64,0,0);
INSERT INTO categories VALUES(28,'Health','','nodig','#90d731','IconDeviceHeartMonitorFilled',1,'Health',NULL,0,1);
INSERT INTO categories VALUES(29,'Doctor Visits','','nodig','#90d731','IconFaceMaskFilled',1,'Doctor Visits',28,0,0);
INSERT INTO categories VALUES(30,'Health Insurance','','nodig','#90d731','IconShieldCheckFilled',1,'Health Insurance',28,0,0);
INSERT INTO categories VALUES(31,'Medication','','nodig','#90d731','IconPillFilled',1,'Medication',28,0,0);
INSERT INTO categories VALUES(32,'Dental Care','','nodig','#90d731','IconMedicalCrossFilled',1,'Dental Care',28,0,0);
INSERT INTO categories VALUES(33,'Eye Care','','nodig','#90d731','IconEyeglassFilled',1,'Eye Care',28,0,0);
INSERT INTO categories VALUES(34,'Sport','','willen','#90d731','IconBarbellFilled',1,'Sport',28,0,0);
INSERT INTO categories VALUES(35,'Life Insurance','','nodig','#90d731','IconUmbrellaFilled',1,'Life Insurance',28,0,0);
INSERT INTO categories VALUES(36,'Housing','','nodig','#489bd8','IconHome2Filled',1,'Housing',NULL,0,1);
INSERT INTO categories VALUES(37,'Utilities','','nodig','#489bd8','IconBoltFilled',1,'Utilities',36,0,0);
INSERT INTO categories VALUES(38,'Internet','','nodig','#489bd8','IconCloudFilled',1,'Internet',36,0,0);
INSERT INTO categories VALUES(39,'Phone','','nodig','#489bd8','IconDeviceMobileFilled',1,'Phone',36,0,0);
INSERT INTO categories VALUES(40,'Income','income','nodig','#15cf85','IconCoinFilled',1,'Income',NULL,0,1);
INSERT INTO categories VALUES(41,'Benefits','income','willen','#15cf85','IconSparklesFilled',1,'Benefits',40,0,0);
INSERT INTO categories VALUES(42,'Other Income','income','willen','#15cf85','IconCashBanknoteFilled',1,'Other Income',40,0,0);
INSERT INTO categories VALUES(43,'Refunds','income','willen','#15cf85','IconExchangeFilled',1,'Refunds',40,0,0);
INSERT INTO categories VALUES(44,'Reimbursement','income','willen','#15cf85','IconReplaceFilled',1,'Reimbursement',40,0,0);
INSERT INTO categories VALUES(45,'Salary','income','willen','#15cf85','IconCreditCardFilled',1,'Salary',40,0,0);
INSERT INTO categories VALUES(46,'Loans','','schulden','#b4534b','IconReportMoneyFilled',1,'Loans',80,0,0);
INSERT INTO categories VALUES(47,'Personal Care','','willen','#faac6c','IconHeartFilled',1,'Personal Care',NULL,0,1);
INSERT INTO categories VALUES(48,'Beauty Services','','nodig','#faac6c','IconFlowerFilled',1,'Beauty Services',47,0,0);
INSERT INTO categories VALUES(49,'Cosmetics','','willen','#faac6c','IconDropletFilled',1,'Cosmetics',47,0,0);
INSERT INTO categories VALUES(50,'Massage & Spa','','willen','#faac6c','IconSparklesFilled',1,'Massage & Spa',47,0,0);
INSERT INTO categories VALUES(51,'Pets','','nodig','#4a35de','IconPawFilled',1,'Pets',NULL,0,1);
INSERT INTO categories VALUES(52,'Veterinary','','nodig','#4a35de','IconBoneFilled',1,'Veterinary',51,0,0);
INSERT INTO categories VALUES(53,'Transportation','','nodig','#21cabe','IconCarFilled',1,'Transportation',NULL,0,1);
INSERT INTO categories VALUES(54,'Fuel','','nodig','#21cabe','IconGasStationFilled',1,'Fuel',53,0,0);
INSERT INTO categories VALUES(55,'Public Transportation','','nodig','#21cabe','IconTrainFilled',1,'Public Transportation',53,0,0);
INSERT INTO categories VALUES(56,'Car maintenance','','nodig','#21cabe','IconEngineFilled',1,'Car maintenance',53,0,0);
INSERT INTO categories VALUES(57,'Parking','','nodig','#21cabe','IconParkingCircleFilled',1,'Parking',53,0,0);
INSERT INTO categories VALUES(58,'Travel','','willen','#de3575','IconWorldFilled',1,'Travel',NULL,0,1);
INSERT INTO categories VALUES(59,'Accommodation','','willen','#de3575','IconHome2Filled',1,'Accommodation',58,0,0);
INSERT INTO categories VALUES(60,'Activities','','willen','#de3575','IconSpeedboatFilled',1,'Activities',58,0,0);
INSERT INTO categories VALUES(61,'Car Rentals','','willen','#de3575','IconCaravanFilled',1,'Car Rentals',58,0,0);
INSERT INTO categories VALUES(62,'Flights','','willen','#de3575','IconPlaneDepartureFilled',1,'Flights',58,0,0);
INSERT INTO categories VALUES(63,'Travel Insurance','','willen','#de3575','IconShieldFilled',1,'Travel Insurance',58,0,0);
INSERT INTO categories VALUES(64,'Other','','willen','#8a8a96','IconCategoryFilled',1,'Other',NULL,0,1);
INSERT INTO categories VALUES(65,'Rent','','nodig','#489bd8','IconKeyFilled',1,'Rent',36,0,0);
INSERT INTO categories VALUES(66,'Building administration','','nodig','#489bd8','IconBuildingCommunity',1,'Building administration',36,0,0);
INSERT INTO categories VALUES(67,'Home repairs','','nodig','#489bd8','IconTool',1,'Home repairs',36,0,0);
INSERT INTO categories VALUES(68,'Music','','willen','#6e88eb','IconMusic',1,'Music',7,0,0);
INSERT INTO categories VALUES(69,'Cloud storage','','willen','#6e88eb','IconCloudComputingFilled',1,'Cloud storage',7,0,0);
INSERT INTO categories VALUES(70,'Memberships','','willen','#6e88eb','IconIdFilled',1,'Memberships',7,0,0);
INSERT INTO categories VALUES(71,'Account maintenance fee','','nodig','#15c556','IconWallet',1,'Account maintenance fee',17,0,0);
INSERT INTO categories VALUES(72,'4x1000 tax','','nodig','#15c556','IconReceiptDollarFilled',1,'4x1000 tax',17,0,0);
INSERT INTO categories VALUES(73,'Insurance','','nodig','#15c556','IconShieldCheckFilled',1,'Insurance',17,0,0);
INSERT INTO categories VALUES(74,'Taxi & ride apps','','nodig','#21cabe','IconCarFilled',1,'Taxi & ride apps',53,0,0);
INSERT INTO categories VALUES(75,'SOAT & vehicle inspection','','nodig','#21cabe','IconCertificate',1,'SOAT & vehicle inspection',53,0,0);
INSERT INTO categories VALUES(76,'Tolls','','nodig','#21cabe','IconRoad',1,'Tolls',53,0,0);
INSERT INTO categories VALUES(77,'Corner shop & bakery','','nodig','#ef5b3f','IconBreadFilled',1,'Corner shop & bakery',23,0,0);
INSERT INTO categories VALUES(78,'Cafés','','willen','#ef5b3f','IconMugFilled',1,'Cafés',23,0,0);
INSERT INTO categories VALUES(79,'Donations & tithe','','willen','#8a8a96','IconGiftFilled',1,'Donations & tithe',64,0,0);
INSERT INTO categories VALUES(80,'Debts','','schulden','#b4534b','IconScaleFilled',1,'Debts',NULL,0,1);
INSERT INTO categories VALUES(81,'Mortgage payment','','schulden','#b4534b','IconBuildingBank',1,'Mortgage payment',80,0,0);
INSERT INTO categories VALUES(82,'Credit cards','','schulden','#b4534b','IconCreditCardFilled',1,'Credit cards',80,0,0);
INSERT INTO categories VALUES(83,'Interest','','schulden','#b4534b','IconDiscountFilled',1,'Interest',80,0,0);
INSERT INTO categories VALUES(84,'Family support','','nodig','#e58a3c','IconLifebuoyFilled',1,'Family support',NULL,0,1);
INSERT INTO categories VALUES(85,'Other family support','','nodig','#e58a3c','IconLifebuoyFilled',1,'Other family support',84,0,0);
INSERT INTO categories VALUES(86,'Personal money','','willen','#5aa9a2','IconUserFilled',1,'Personal money',NULL,0,1);
INSERT INTO categories VALUES(87,'Personal money 1','','willen','#5aa9a2','IconUserFilled',1,'Personal money 1',86,0,0);
INSERT INTO categories VALUES(88,'Personal money 2','','willen','#5aa9a2','IconUserFilled',1,'Personal money 2',86,0,0);
CREATE TABLE merchants (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT    NOT NULL,
      normalized_key TEXT    NOT NULL UNIQUE,
      icon           TEXT,
      color          TEXT,
      deleted        INTEGER NOT NULL DEFAULT 0,
      default_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      created_at     TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE merchant_patterns (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
      pattern     TEXT    NOT NULL,
      match_type  TEXT    NOT NULL DEFAULT 'contains',
      created_at  TEXT    DEFAULT (datetime('now')),
      UNIQUE(merchant_id, pattern)
    );
CREATE TABLE transactions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      date            TEXT    NOT NULL,
      direction       TEXT    NOT NULL,
      type            TEXT    NOT NULL,
      amount          REAL    NOT NULL,
      description     TEXT    NOT NULL,
      raw_description TEXT,
      category_id     INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      merchant_id     INTEGER REFERENCES merchants(id) ON DELETE SET NULL,
      source          TEXT    NOT NULL DEFAULT 'manual',
      import_hash     TEXT    UNIQUE,
      account         TEXT,
      counter_account TEXT,
      notes           TEXT,
      created_at      TEXT    DEFAULT (datetime('now'))
    , manually_categorized INTEGER NOT NULL DEFAULT 0, is_reimbursement INTEGER NOT NULL DEFAULT 0, exclude_from_reports INTEGER NOT NULL DEFAULT 0, is_manual_transfer INTEGER NOT NULL DEFAULT 0, custom_name TEXT, budget_type_override TEXT, receipt_url TEXT, reported_balance REAL, ai_suggested_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL, goal_id INTEGER REFERENCES goals(id) ON DELETE SET NULL, recurring_item_id INTEGER REFERENCES recurring_items(id) ON DELETE SET NULL, shared_with_count INTEGER, transfer_pair_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL, not_transfer INTEGER NOT NULL DEFAULT 0, brand_icon TEXT, brand_icon_color TEXT, brand_icon_bg_color TEXT, expected_reimbursement REAL, corrected_amount REAL, transfer_type TEXT);
CREATE TABLE recurring_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      type        TEXT    NOT NULL,
      amount      REAL,
      frequency   TEXT    NOT NULL DEFAULT 'monthly',
      due_day     INTEGER,
      category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      budget_type TEXT,
      active      INTEGER NOT NULL DEFAULT 1,
      notes       TEXT
    , match_whole_word INTEGER NOT NULL DEFAULT 0, icon TEXT, icon_color TEXT, match_pattern TEXT, match_amount REAL, friendly_name TEXT, match_amount_min REAL, match_amount_max REAL, source TEXT NOT NULL DEFAULT 'manual', signature TEXT, dismissed INTEGER NOT NULL DEFAULT 0, start_date TEXT, end_date TEXT, shared_reimbursed_amount REAL, shared_with_count INTEGER, is_reimbursement INTEGER NOT NULL DEFAULT 0, plan_total REAL, plan_parts INTEGER, paused INTEGER NOT NULL DEFAULT 0, alt_match_patterns TEXT);
CREATE TABLE savings_goals (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      name                 TEXT    NOT NULL,
      target_amount        REAL    NOT NULL,
      current_amount       REAL    NOT NULL DEFAULT 0,
      monthly_contribution REAL,
      start_date           TEXT,
      end_date             TEXT,
      color                TEXT,
      active               INTEGER NOT NULL DEFAULT 1
    , icon TEXT);
CREATE TABLE budget_targets (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      year          INTEGER NOT NULL,
      month         INTEGER NOT NULL,
      category_id   INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      target_amount REAL    NOT NULL
    );
CREATE TABLE category_rules (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id     INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      name_pattern    TEXT,
      name_wildcard   INTEGER NOT NULL DEFAULT 1,
      amount          REAL,
      created_at      TEXT DEFAULT (datetime('now'))
    , name_whole_word INTEGER NOT NULL DEFAULT 0, direction TEXT, amount_min REAL, amount_max REAL, bank_id INTEGER REFERENCES banks(id) ON DELETE SET NULL);
INSERT INTO category_rules VALUES(1,1,'DUO',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(2,1,'Studielink',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(3,1,'CITO',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(4,1,'CIBT',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(5,1,'LOI',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(6,1,'NCOI',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(7,1,'NTI',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(8,1,'Open Universiteit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(9,1,'Hogeschool',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(10,1,'Universiteit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(11,1,'ROC',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(12,1,'MBO',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(13,1,'Fontys',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(14,1,'Hanze',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(15,1,'Avans',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(16,1,'Inholland',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(17,1,'Saxion',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(18,1,'Windesheim',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(19,1,'Leiden University',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(20,1,'TU Delft',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(21,1,'Erasmus Universiteit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(22,1,'Universiteit Utrecht',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(23,1,'Radboud',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(24,1,'Maastricht University',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(25,3,'Eventbrite',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(26,3,'Pathe',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(27,3,'Pathé',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(28,3,'Efteling',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(29,3,'Walibi',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(30,3,'Toverland',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(31,3,'Duinrell',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(32,3,'Madurodam',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(33,3,'Beekse Bergen',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(34,3,'Avonturenpark Hellendoorn',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(35,3,'Ticketmaster',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(36,3,'TicketSwap',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(37,4,'Hobby',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(38,4,'Hobbyshop',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(39,4,'Intertoys',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(40,4,'Spellenwinkel',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(41,4,'Boardgame',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(42,4,'Bordspel',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(43,4,'Modelbouw',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(44,5,'Pathé',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(45,5,'Pathe',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(46,5,'Vue Cinema',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(47,5,'Kinepolis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(48,6,'Bowling',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(49,6,'GlowGolf',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(50,6,'Escape Room',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(51,6,'Karting',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(52,8,'Netflix',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(53,8,'Disney',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(54,8,'Disney+',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(55,8,'HBO',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(56,8,'Max',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(57,8,'Videoland',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(58,8,'Viaplay',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(59,8,'Spotify',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(60,8,'Apple Music',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(61,8,'Amazon Prime',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(62,8,'Prime Video',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(63,8,'NLZIET',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(64,9,'Steam',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(65,9,'Valve',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(66,9,'PlayStation',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(67,9,'Sony Interactive',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(68,9,'Xbox',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(69,9,'Nintendo',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(70,9,'Epic Games',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(71,9,'Battle.net',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(72,10,'App Store',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(73,10,'APPLE.COM/BILL',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(74,10,'Google Play',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(75,10,'Google*',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(76,10,'OpenAI',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(77,10,'ChatGPT',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(78,10,'Suno',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(79,10,'Adobe',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(80,10,'Microsoft 365',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(81,10,'Dropbox',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(82,12,'Zalando',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(83,12,'About You',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(84,12,'H&M',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(85,12,'C&A',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(86,12,'nike',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(87,12,'WE Fashion',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(88,12,'Vero Moda',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(89,12,'Only',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(90,12,'JBC',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(91,12,'Bershka',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(92,12,'Pull&Bear',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(93,12,'Primark',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(94,12,'Zara',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(95,12,'Foot Locker',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(96,13,'Coolblue',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(97,13,'MediaMarkt',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(98,13,'Alternate',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(99,13,'Azerty',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(100,13,'Megekko',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(101,13,'Amac',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(102,13,'BCC',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(103,14,'IKEA',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(104,14,'Action',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(105,14,'HEMA',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(106,14,'Xenos',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(107,14,'Blokker',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(108,14,'Leen Bakker',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(109,14,'Kwantum',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(110,14,'Jysk',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(111,14,'Praxis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(112,14,'Gamma',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(113,14,'Karwei',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(114,14,'Hornbach',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(115,15,'Bol.com',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(116,15,'Amazon',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(117,15,'AliExpress',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(118,15,'Temu',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(119,15,'Wehkamp',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(120,15,'Vinted',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(121,15,'Marktplaats',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(122,16,'Kinderopvang',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(123,16,'KDV',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(124,16,'BSO',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(125,16,'Buitenschoolse opvang',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(126,16,'Gastouder',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(127,16,'Peuteropvang',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(128,16,'Consultatiebureau',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(129,16,'Jeugdzorg',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(130,16,'Kinderbijslag',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(131,16,'Schoolreis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(132,16,'Ouderbijdrage',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(133,18,'ING Bank',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(134,18,'ABN AMRO',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(135,18,'Rabobank',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(136,18,'Bunq',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(137,18,'Revolut',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(138,18,'Bankkosten',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(139,18,'Kosten rekening',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(140,18,'Servicekosten',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(141,18,'Maandbijdrage',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(142,19,'DEGIRO',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(143,19,'Trade Republic',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(144,19,'Trading 212',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(145,19,'eToro',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(146,19,'Interactive Brokers',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(147,19,'Bux',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(148,19,'Meesman',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(149,19,'Brand New Day',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(150,19,'Bitvavo',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(151,19,'Coinbase',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(152,19,'Crypto.com',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(153,20,'Zakgeld',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(154,20,'Pocket money',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(155,21,'Spaarrekening',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(156,21,'Sparen',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(157,21,'Savings',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(158,21,'Overboeking spaarrekening',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(159,22,'Belastingdienst',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(160,22,'Gemeentelijke belasting',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(161,22,'Waterschapsbelasting',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(162,22,'Rijksbelasting',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(163,22,'Inkomstenbelasting',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(164,22,'BTW',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(165,24,'Albert Heijn',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(166,24,'AH TO GO',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(167,24,'AHOLD',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(168,24,'Jumbo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(169,24,'PLUS',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(170,24,'Coop',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(171,24,'Dirk',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(172,24,'DekaMarkt',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(173,24,'Lidl',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(174,24,'Aldi',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(175,24,'Spar',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(176,24,'Ekoplaza',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(177,24,'Picnic',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(178,24,'Crisp',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(179,24,'Boni',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(180,24,'exito',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(181,24,'carulla',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(182,24,'d1',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(183,24,'ara',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(184,24,'tiendas ara',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(185,24,'olimpica',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(186,24,'oxxo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(187,25,'Thuisbezorgd',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(188,25,'Takeaway',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(189,25,'Uber Eats',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(190,25,'Deliveroo',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(191,25,'Domino',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(192,25,'New York Pizza',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(193,25,'rappi',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(194,26,'Restaurant',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(195,26,'Cafe',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(196,26,'Café',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(197,26,'Bistro',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(198,26,'Eetcafe',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(199,26,'McDonalds',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(200,26,'Burger King',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(201,26,'KFC',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(202,26,'Subway',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(203,27,'Greetz',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(204,27,'Hallmark',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(205,27,'Bloomon',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(206,27,'Bol.com',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(207,27,'Cadeau',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(208,27,'Cadeaubon',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(209,27,'Giftcard',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(210,27,'Gift Card',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(211,27,'YourSurprise',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(212,27,'Fleurop',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(213,27,'Topbloemen',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(214,29,'Huisarts',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(215,29,'Apotheek',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(216,29,'Ziekenhuis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(217,29,'UMC',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(218,29,'Mediq',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(219,29,'Zorggroep',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(220,29,'Polikliniek',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(221,29,'Specialist',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(222,29,'Fysiotherapie',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(223,29,'Fysiotherapeut',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(224,30,'Zilveren Kruis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(225,30,'CZ',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(226,30,'VGZ',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(227,30,'Menzis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(228,30,'DSW',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(229,30,'ONVZ',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(230,30,'Ditzo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(231,30,'De Friesland',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(232,30,'Interpolis',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(233,30,'Aevitae',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(234,31,'Apotheek',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(235,31,'Mediq',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(236,31,'Pharmacie',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(237,31,'Medicijn',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(238,31,'Recept',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(239,32,'Tandarts',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(240,32,'Tandheelkunde',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(241,32,'Dental',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(242,32,'Mondzorg',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(243,32,'Orthodont',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(244,33,'Opticien',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(245,33,'Optiek',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(246,33,'Specsavers',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(247,33,'Pearle',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(248,33,'Hans Anders',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(249,33,'Eyewish',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(250,33,'Eyes and More',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(251,33,'Lenzenwinkel',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(252,34,'Basic-Fit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(253,34,'SportCity',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(254,34,'TrainMore',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(255,34,'David Lloyd',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(256,34,'OneFit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(257,34,'ClassPass',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(258,34,'CrossFit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(259,34,'Zwembad',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(260,34,'Fitness',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(261,35,'Levensverzekering',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(262,35,'Nationale Nederlanden',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(263,35,'NN',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(264,35,'Aegon',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(265,35,'ASR',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(266,35,'Allianz',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(267,35,'Achmea',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(268,37,'Vattenfall',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(269,37,'Eneco',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(270,37,'Essent',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(271,37,'Greenchoice',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(272,37,'Oxxio',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(273,37,'Budget Energie',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(274,37,'Vitens',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(275,37,'Waternet',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(276,37,'PWN',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(277,37,'afinia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(278,37,'acuacar',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(279,37,'surtigas',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(280,37,'codensa',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(281,37,'epm',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(282,38,'KPN',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(283,38,'Ziggo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(284,38,'Odido',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(285,38,'T-Mobile',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(286,38,'Delta',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(287,38,'Caiway',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(288,38,'Youfone',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(289,38,'Freedom Internet',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(290,39,'KPN Mobiel',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(291,39,'Vodafone',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(292,39,'Odido',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(293,39,'Ben',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(294,39,'Simyo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(295,39,'Lebara',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(296,39,'Hollandsnieuwe',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(297,39,'claro',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(298,39,'tigo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(299,39,'movistar',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(300,39,'etb',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(301,41,'UWV',1,NULL,'2026-12-22 19:15:12',1,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(302,41,'SVB',1,NULL,'2026-12-22 19:15:12',1,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(303,41,'Kinderbijslag',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(304,41,'Toeslag',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(305,41,'Belastingdienst',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(306,41,'Huurtoeslag',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(307,41,'Zorgtoeslag',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(308,41,'Kinderopvangtoeslag',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(309,42,'Marktplaats',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(310,42,'Vinted',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(311,42,'Verkoop',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(312,42,'Freelance',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(313,43,'Terugbetaling',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(314,43,'Restitutie',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(315,43,'Refund',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(316,43,'Retour',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(317,43,'Credit',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(318,44,'Tikkie',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(319,44,'Betaalverzoek',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(320,44,'Terugbetaling',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(321,44,'Vergoeding',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(322,44,'Declaratie',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(323,45,'Salaris',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(324,45,'Loon',1,NULL,'2026-12-22 19:15:12',1,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(325,45,'Payroll',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(326,45,'Salary',1,NULL,'2026-12-22 19:15:12',0,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(327,45,'Wage',1,NULL,'2026-12-22 19:15:12',1,'income',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(328,46,'DUO',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(329,46,'Klarna',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(330,46,'Santander',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(331,46,'Freo',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(332,46,'Defam',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(333,46,'Lening',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(334,46,'Loan',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(335,48,'Kapper',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(336,48,'Hair',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(337,48,'Salon',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(338,48,'Beautysalon',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(339,48,'Schoonheid',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(340,48,'Nagel',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(341,48,'Nails',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(342,48,'Lash',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(343,49,'Douglas',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(344,49,'ICI Paris',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(345,49,'Kruidvat',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(346,49,'Etos',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(347,49,'Rituals',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(348,49,'Sephora',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(349,49,'Parfum',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(350,50,'Massage',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(351,50,'Spa',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(352,50,'Wellness',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(353,50,'Sauna',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(354,52,'Dierenarts',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(355,52,'Dierenkliniek',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(356,52,'AniCura',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(357,52,'Evidensia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(358,52,'Medpets',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(359,52,'Pets Place',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(360,54,'Shell',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(361,54,'BP',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(362,54,'Esso',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(363,54,'TotalEnergies',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(364,54,'Tango',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(365,54,'TinQ',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(366,54,'Avia',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(367,54,'Gulf',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(368,55,'NS',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(369,55,'Nederlandse Spoorwegen',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(370,55,'OV-chipkaart',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(371,55,'Connexxion',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(372,55,'Arriva',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(373,55,'GVB',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(374,55,'RET',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(375,55,'Qbuzz',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(376,57,'Parkmobile',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(377,57,'EasyPark',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(378,57,'Yellowbrick',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(379,57,'Q-Park',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(380,57,'Interparking',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(381,57,'P1',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(382,59,'Booking.com',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(383,59,'Booking',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(384,59,'Airbnb',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(385,59,'Hotels.com',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(386,59,'Expedia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(387,59,'Trivago',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(388,59,'Belvilla',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(389,59,'Center Parcs',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(390,59,'Landal',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(391,59,'Roompot',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(392,59,'Vakantiepark',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(393,59,'Hotel',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(394,59,'Hostel',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(395,60,'GetYourGuide',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(396,60,'Viator',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(397,60,'Tripadvisor',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(398,60,'Tours',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(399,60,'Excursie',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(400,60,'Safari',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(401,60,'Attractie',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(402,60,'Museum',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(403,61,'Rentalcars',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(404,61,'Sixt',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(405,61,'Europcar',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(406,61,'Hertz',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(407,61,'Avis',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(408,61,'Budget',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(409,61,'Enterprise',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(410,61,'Sunny Cars',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(411,61,'Autoverhuur',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(412,62,'KLM',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(413,62,'Transavia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(414,62,'Ryanair',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(415,62,'easyJet',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(416,62,'Vueling',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(417,62,'TUI Fly',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(418,62,'Corendon',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(419,62,'Lufthansa',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(420,62,'Schiphol',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(421,62,'Vliegticket',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(422,62,'Flight',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(423,63,'Reisverzekering',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(424,63,'ANWB',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(425,63,'Allianz',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(426,63,'Centraal Beheer',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(427,63,'Univé',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(428,63,'Nationale Nederlanden',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(429,63,'Aegon',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(430,65,'arriendo',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(431,65,'arrendamiento',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(432,66,'cuota de administracion',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(433,66,'administracion',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(434,67,'ferreteria',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(435,68,'youtube music',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(436,68,'deezer',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(437,68,'tidal',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(438,68,'amazon music',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(439,69,'icloud',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(440,69,'onedrive',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(441,69,'google one',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(442,69,'google drive',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(443,69,'mega.nz',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(444,70,'membresia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(445,70,'membresía',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(446,70,'smart fit',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(447,70,'bodytech',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(448,71,'cuota de manejo',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(449,71,'manejo de cuenta',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(450,72,'4x1000',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(451,72,'gravamen',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(452,73,'aseguradora',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(453,73,'seguros bolivar',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(454,73,'seguros sura',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(455,73,'mapfre',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(456,74,'uber',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(457,74,'didi',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(458,74,'cabify',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(459,74,'indriver',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(460,74,'taxi',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(461,75,'soat',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(462,75,'tecnomecanica',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(463,76,'peaje',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(464,76,'telepeaje',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(465,77,'panaderia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(466,77,'dulceria',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(467,77,'pasteleria',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(468,77,'tienda',1,NULL,'2026-12-22 19:15:12',1,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(469,78,'juan valdez',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(470,78,'tostao',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(471,79,'donacion',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(472,79,'diezmo',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(473,79,'iglesia',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(474,81,'credito hipotecario',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(475,81,'hipoteca',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(476,81,'cuota de vivienda',1,NULL,'2026-12-22 19:15:12',0,NULL,NULL,NULL,NULL);
INSERT INTO category_rules VALUES(477,83,'intereses',1,NULL,'2026-12-22 19:15:12',0,'expense',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(478,83,'interes',1,NULL,'2026-12-22 19:15:12',1,'expense',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(479,85,'efecty',1,NULL,'2026-12-22 19:15:12',0,'expense',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(480,85,'giro',1,NULL,'2026-12-22 19:15:12',1,'expense',NULL,NULL,NULL);
INSERT INTO category_rules VALUES(481,85,'apoyo',1,NULL,'2026-12-22 19:15:12',1,'expense',NULL,NULL,NULL);
CREATE TABLE debts (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      name             TEXT    NOT NULL,
      direction        TEXT    NOT NULL DEFAULT 'owe',
      starting_balance REAL    NOT NULL,
      minimum_payment  REAL    NOT NULL DEFAULT 0,
      -- Optional annual nominal percentage; null = interest-free (lib/debt-interest.ts).
      interest_rate    REAL,
      start_month      TEXT    NOT NULL,
      -- Date starting_balance was true; null reads as start_date (debt-shared.ts).
      balance_date     TEXT,
      color            TEXT,
      notes            TEXT
    , category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL, icon TEXT, end_month TEXT, start_date TEXT, original_amount REAL);
CREATE TABLE debt_recurring (
      debt_id           INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
      recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
      PRIMARY KEY (debt_id, recurring_item_id)
    );
CREATE TABLE reimbursements (
      id                           INTEGER PRIMARY KEY AUTOINCREMENT,
      reimbursement_transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      original_transaction_id      INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      amount                       REAL    NOT NULL,
      created_at                   TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE transaction_splits (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      amount         REAL    NOT NULL,
      category_id    INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      position       INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE budgets (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      amount     REAL    NOT NULL,
      period     TEXT    NOT NULL DEFAULT 'monthly',
      start_day  INTEGER NOT NULL DEFAULT 1,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE app_settings (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
INSERT INTO app_settings VALUES('default_categories_seeded','1');
INSERT INTO app_settings VALUES('merchant_city_names_cleaned','2026-12-22T19:15:12.487Z');
INSERT INTO app_settings VALUES('category_groups_migrated','2026-12-22T19:15:12.490Z');
INSERT INTO app_settings VALUES('category_kinds_backfilled','2026-12-22T19:15:12.491Z');
INSERT INTO app_settings VALUES('recurring_detection_v2_migrated','2026-12-22T19:15:12.491Z');
INSERT INTO app_settings VALUES('colombia_categories_added','1');
INSERT INTO app_settings VALUES('budget_group_categories_added','1');
INSERT INTO app_settings VALUES('loans_moved_to_debts','1');
INSERT INTO app_settings VALUES('default_budget_parts_four','1');
CREATE TABLE financial_month_overrides (
      month      TEXT PRIMARY KEY,
      start_day  INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
CREATE TABLE variable_prognose_overrides (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id     INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      month           TEXT    NOT NULL,
      override_amount REAL    NOT NULL
    );
CREATE TABLE vermogen_accounts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT    NOT NULL,
      type         TEXT    NOT NULL,
      value        REAL    NOT NULL DEFAULT 0,
      color        TEXT,
      notes        TEXT,
      last_updated TEXT,
      active       INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT    DEFAULT (datetime('now'))
    , include_in_net_worth INTEGER NOT NULL DEFAULT 1, icon TEXT, account_number TEXT, match_names TEXT);
CREATE TABLE vermogen_account_values (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES vermogen_accounts(id) ON DELETE CASCADE,
      date       TEXT    NOT NULL,
      value      REAL    NOT NULL,
      created_at TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE net_worth_snapshots (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      date         TEXT    NOT NULL UNIQUE,
      net_worth    REAL    NOT NULL,
      total_assets REAL    NOT NULL,
      total_debt   REAL    NOT NULL,
      created_at   TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE financial_health_snapshots (
      month        TEXT PRIMARY KEY,
      score        REAL NOT NULL,
      net_worth    REAL,
      savings_rate REAL,
      breakdown    TEXT,
      updated_at   TEXT DEFAULT (datetime('now'))
    );
CREATE TABLE users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT    NOT NULL UNIQUE,
      name          TEXT    NOT NULL,
      first_name    TEXT,
      last_name     TEXT,
      birthday      TEXT,
      password_hash TEXT    NOT NULL,
      is_admin      INTEGER NOT NULL DEFAULT 0,
      avatar_url    TEXT,
      guide_state   TEXT,
      created_at    TEXT    DEFAULT (datetime('now'))
    , totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_backup_codes TEXT, auth_background TEXT, onboarding_complete INTEGER NOT NULL DEFAULT 1);
CREATE TABLE sessions (
      id         TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
CREATE TABLE goals (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_type            TEXT    NOT NULL,
      name                 TEXT    NOT NULL,
      target_amount        REAL    NOT NULL DEFAULT 0,
      current_amount       REAL    NOT NULL DEFAULT 0,
      monthly_contribution REAL,
      category_id          INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      recurrence           TEXT    NOT NULL DEFAULT 'none',
      start_date           TEXT,
      end_date             TEXT,
      color                TEXT,
      icon                 TEXT,
      active               INTEGER NOT NULL DEFAULT 1,
      created_at           TEXT    DEFAULT (datetime('now'))
    );
CREATE TABLE mfa_challenges (
      id           TEXT PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      remember_me  INTEGER NOT NULL DEFAULT 0,
      redirect_to  TEXT,
      attempts     INTEGER NOT NULL DEFAULT 0,
      expires_at   TEXT NOT NULL,
      created_at   TEXT DEFAULT (datetime('now'))
    );
CREATE TABLE bill_payments (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
      month             TEXT    NOT NULL,
      transaction_id    INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      amount            REAL,
      paid_at           TEXT DEFAULT (datetime('now')),
      UNIQUE(recurring_item_id, month)
    );
CREATE TABLE bill_skips (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
      month             TEXT    NOT NULL,
      created_at        TEXT DEFAULT (datetime('now')),
      UNIQUE(recurring_item_id, month)
    );
CREATE TABLE bank_connections (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    aspsp_name     TEXT    NOT NULL,
    aspsp_country  TEXT    NOT NULL,
    session_id     TEXT    NOT NULL UNIQUE,
    valid_until    TEXT    NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'active',
    last_synced_at TEXT,
    last_result    TEXT,
    import_from    TEXT,
    created_at     TEXT    DEFAULT (datetime('now'))
  );
CREATE TABLE bank_connection_accounts (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id    INTEGER NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
    account_uid      TEXT    NOT NULL,
    iban             TEXT,
    name             TEXT,
    currency         TEXT,
    cash_account_type TEXT,
    bank_id          INTEGER REFERENCES banks(id) ON DELETE SET NULL,
    mapped           INTEGER NOT NULL DEFAULT 0,
    last_synced_date TEXT,
    UNIQUE(connection_id, account_uid)
  );
CREATE TABLE activity_log (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    at             TEXT    NOT NULL DEFAULT (datetime('now')),
    user_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind           TEXT    NOT NULL,
    summary        TEXT    NOT NULL,
    params         TEXT,
    affected_count INTEGER NOT NULL DEFAULT 0,
    refs           TEXT,
    undo_data      TEXT,
    undone_at      TEXT
  );
CREATE TABLE invites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token      TEXT    NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT    NOT NULL,
    used_at    TEXT,
    used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT    DEFAULT (datetime('now'))
  );
CREATE TABLE recurring_suggestions (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    signature         TEXT    NOT NULL UNIQUE,
    group_key         TEXT    NOT NULL,
    status            TEXT    NOT NULL DEFAULT 'pending',
    name              TEXT    NOT NULL,
    type              TEXT    NOT NULL,
    frequency         TEXT    NOT NULL,
    due_day           INTEGER,
    start_date        TEXT,
    amount            REAL,
    amount_min        REAL,
    amount_max        REAL,
    match_pattern     TEXT    NOT NULL,
    match_amount      REAL,
    match_amount_min  REAL,
    match_amount_max  REAL,
    budget_type       TEXT,
    merchant_id       INTEGER REFERENCES merchants(id) ON DELETE SET NULL,
    occurrences       INTEGER NOT NULL DEFAULT 0,
    first_date        TEXT,
    last_date         TEXT,
    confidence        REAL    NOT NULL DEFAULT 0,
    curated           INTEGER NOT NULL DEFAULT 0,
    transaction_ids   TEXT,
    recurring_item_id INTEGER REFERENCES recurring_items(id) ON DELETE SET NULL,
    was_active        INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT    DEFAULT (datetime('now')),
    updated_at        TEXT    DEFAULT (datetime('now'))
  );
CREATE TABLE debt_payments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    debt_id    INTEGER NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL DEFAULT 'extra',
    date       TEXT    NOT NULL,
    amount     REAL    NOT NULL,
    note       TEXT,
    created_at TEXT    DEFAULT (datetime('now'))
  );
CREATE TABLE notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL,
    subject    TEXT    NOT NULL,
    day        TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    params     TEXT,
    href       TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    read_at    TEXT,
    cleared_at TEXT
  );
CREATE TABLE push_subscriptions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint     TEXT    NOT NULL UNIQUE,
    keys         TEXT    NOT NULL,
    label        TEXT,
    locale       TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT,
    failed_at    TEXT
  );
CREATE TABLE idempotency_keys (
    key           TEXT    NOT NULL,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status        INTEGER NOT NULL,
    response_body TEXT    NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, key)
  );
CREATE TABLE savings_month_overrides (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    goal_id         INTEGER NOT NULL REFERENCES savings_goals(id) ON DELETE CASCADE,
    month           TEXT    NOT NULL,
    override_amount REAL    NOT NULL,
    UNIQUE(goal_id, month)
  );
CREATE TABLE prognose_overrides (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    recurring_item_id INTEGER NOT NULL REFERENCES recurring_items(id) ON DELETE CASCADE,
    month             TEXT    NOT NULL,
    amount            REAL    NOT NULL,
    UNIQUE(recurring_item_id, month)
  );
CREATE TABLE banks (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    account_number  TEXT    UNIQUE,
    display_name    TEXT,
    card_type       TEXT,
    expiration_date TEXT,
    created_at      TEXT    DEFAULT (datetime('now'))
  , starting_balance REAL, starting_date TEXT, icon TEXT, color TEXT, transfer_kind TEXT, include_in_net_worth INTEGER NOT NULL DEFAULT 0, overdraft_limit REAL, match_names TEXT);
CREATE TABLE import_profiles (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      label             TEXT    NOT NULL,
      header_signature  TEXT    NOT NULL UNIQUE,
      mapping           TEXT    NOT NULL,
      created_at        TEXT    DEFAULT (datetime('now'))
    );
INSERT INTO sqlite_sequence VALUES('categories',88);
INSERT INTO sqlite_sequence VALUES('category_rules',481);
CREATE INDEX idx_transactions_date      ON transactions(date);
CREATE INDEX idx_transactions_category  ON transactions(category_id);
CREATE INDEX idx_transactions_direction ON transactions(direction);
CREATE INDEX idx_category_rules_cat     ON category_rules(category_id);
CREATE INDEX idx_reimbursements_orig ON reimbursements(original_transaction_id);
CREATE INDEX idx_reimbursements_reimb ON reimbursements(reimbursement_transaction_id);
CREATE INDEX idx_transaction_splits_transaction ON transaction_splits(transaction_id);
CREATE INDEX idx_transaction_splits_category ON transaction_splits(category_id);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_transactions_merchant ON transactions(merchant_id);
CREATE INDEX idx_recurring_suggestions_status ON recurring_suggestions(status);
CREATE INDEX idx_debt_payments_debt ON debt_payments(debt_id);
CREATE UNIQUE INDEX notifications_dedupe ON notifications(user_id, kind, subject, day);
CREATE INDEX idx_notifications_user ON notifications(user_id, id);
CREATE INDEX idx_idempotency_keys_created ON idempotency_keys(created_at);
CREATE UNIQUE INDEX merchants_normalized_key_unique ON merchants(normalized_key);
CREATE UNIQUE INDEX merchant_patterns_unique ON merchant_patterns(merchant_id, pattern);
