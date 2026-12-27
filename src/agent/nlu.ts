import type { Allergen, Diet } from '../constants';

export interface ParsedRequest {
  raw: string;
  normalized: string;
  cuisine?: string;
  dishQuery?: string;
  fallbackDishQuery?: string;
  requestedDiet?: Diet;
  requestedDietStrict: boolean;
  extraAllergens: Allergen[];
  maxTotal?: number;
  explicitBudget: boolean;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  quantity: number;
  quantityExplicit: boolean;
  namedRestaurant?: string;
  recommendOnly: boolean;
  dinner: boolean;
  lunch: boolean;
  breakfast: boolean;
  light: boolean;
  dessert: boolean;
  sortBy?: 'relevance' | 'rating' | 'eta' | 'price';
  ambiguous: boolean;
  signals: string[];
}

export const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  panch: 5,
};

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[’']/g, "'")
    .replace(/₹/g, ' rs ')
    .replace(/\brs\.?\s*/g, 'rs ')
    .replace(/\binr\b/g, 'rs')
    .replace(/[?!.,;:"()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCountToken(token: string | undefined): number | null {
  if (!token) return null;
  const lower = token.toLowerCase();
  if (NUMBER_WORDS[lower] != null) return NUMBER_WORDS[lower];
  const n = Number.parseInt(lower, 10);
  return Number.isFinite(n) && n >= 1 && n <= 50 ? n : null;
}

/** Extract a restaurant mention after "from". Runs on the raw-ish text (punctuation kept for boundaries). */
export function extractNamedRestaurant(raw: string): { name?: string; cleaned: string } {
  const re =
    /\bfrom\s+([A-Za-z0-9][A-Za-z0-9 '&.-]{1,44}?)(?=\s*(?:[,.;!?]|\b(?:whatever|what|whatsoever|for|under|below|with|and|please|that|which|who|deliver|delivery|near|in|to|at|on)\b|$))/i;
  const match = raw.match(re);
  if (!match) return { cleaned: raw };
  const captured = match[1].trim().replace(/[.,;!?]+$/g, '').trim();
  const lower = captured.toLowerCase();
  const reject = new Set([
    'last time',
    'before',
    'history',
    'my usual',
    'usual',
    'the usual',
    'yesterday',
    'here',
    'now',
    'now on',
    'you',
    'genie',
    'twiggy',
    'scratch',
    'home',
    'office',
  ]);
  if (captured.length < 2 || reject.has(lower) || /\b(last time|history|before|my usual)\b/i.test(lower)) {
    return { cleaned: raw };
  }
  const cleaned = raw.replace(match[0], ' ');
  return { name: captured, cleaned };
}

const FOOD_PHRASES = [
  'hyderabadi chicken biryani',
  'mysore masala dosa',
  'paneer butter masala',
  'grilled chicken bowl',
  'paneer tikka salad',
  'schezwan fried rice',
  'veg hakka noodles',
  'kung pao chicken',
  'chicken kathi roll',
  'chocolate brownie',
  'peanut chikki',
  'chicken biryani',
  'paneer biryani',
  'mutton biryani',
  'veg dum biryani',
  'egg fried rice',
  'fried rice',
  'hakka noodles',
  'chilli paneer',
  'kadai paneer',
  'butter chicken',
  'dal makhani',
  'chole bhature',
  'aloo paratha',
  'rogan josh',
  'kathi roll',
  'quinoa salad',
  'millet khichdi',
  'sprouts chaat',
  'bhel puri',
  'pani puri',
  'pav bhaji',
  'vada pav',
  'fish fry',
  'crab masala',
  'prawn curry',
  'veg manchurian',
  'gulab jamun',
  'fruit custard',
  'jeera rice',
  'masala dosa',
  'idli sambar',
  'medu vada',
  'rava upma',
  'lemon rice',
  'chettinad chicken',
  'egg biryani',
  'veg thali',
  'dabeli',
  'rasmalai',
  'paneer',
  'biryani',
  'chicken',
  'mutton',
  'prawn',
  'fish',
  'crab',
  'egg',
  'rice',
  'noodles',
  'manchurian',
  'curry',
  'dosa',
  'idli',
  'vada',
  'upma',
  'salad',
  'khichdi',
  'chaat',
  'bhel',
  'puri',
  'pav',
  'paratha',
  'bhature',
  'thali',
  'dal',
  'rogan',
  'roll',
  'brownie',
  'jamun',
  'custard',
  'chikki',
];

const FOOD_REGEX = new RegExp(`\\b(${FOOD_PHRASES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})s?(?![a-z])`, 'gi');

function stripMatches(text: string, regexes: RegExp[]): string {
  let out = text;
  for (const re of regexes) {
    out = out.replace(re, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

interface AllergenPattern {
  allergen: Allergen;
  patterns: RegExp[];
  alsoPeanut?: boolean;
}

const TRIGGER =
  '(?:no|without|avoid|skip|exclude|free\\s+of|free\\s+from|allergic\\s+to|allergy\\s+to|allerg(?:y|ic)\\s+to|intolerant\\s+to|do\\s+not\\s+want|don\'?t\\s+want|not\\s+want)';

const HINGLISH_POSTFIX = '(?:ke\\s+bina|ke\\s+bagair|bina|bagair)';

const ALLERGEN_PATTERNS: AllergenPattern[] = [
  {
    allergen: 'peanut',
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:peanuts?|groundnuts?|moongph?ali)\\b`, 'gi'),
      new RegExp(`\\b(?:peanuts?|groundnuts?|moongph?ali)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\bpeanuts?[\s-]+free\b/gi,
      /\bpeanuts?\s+(?:allergy|allergen)\b/gi,
    ],
  },
  {
    allergen: 'tree_nut',
    alsoPeanut: true,
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:tree\\s*nuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?)\\b`, 'gi'),
      new RegExp(`\\b(?:tree\\s*nuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\b(?:tree\s*nuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?)[\s-]+free\b/gi,
      /\b(?:tree\s*nuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?)\s+(?:allergy|allergen)\b/gi,
    ],
  },
  {
    allergen: 'dairy',
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:dairy|milk|lactose|cheese|butter|ghee|cream|doodh)\\b`, 'gi'),
      new RegExp(`\\b(?:dairy|milk|lactose|cheese|butter|ghee|cream|doodh)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\bdairy[\s-]+free\b/gi,
      /\blactose[\s-]+free\b/gi,
      /\blactose\s+intoleran(?:ce|t)\b/gi,
    ],
  },
  {
    allergen: 'gluten',
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:gluten|wheat)\\b`, 'gi'),
      new RegExp(`\\b(?:gluten|wheat)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\b(?:gluten|wheat)[\s-]+free\b/gi,
      /\bgluten\s+(?:allergy|allergen)\b/gi,
    ],
  },
  {
    allergen: 'soy',
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:soy|soya|soybean|soybeans?)\\b`, 'gi'),
      new RegExp(`\\b(?:soy|soya|soybean|soybeans?)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\b(?:soy|soya|soybean)[\s-]+free\b/gi,
      /\bsoy\s+(?:allergy|allergen)\b/gi,
    ],
  },
  {
    allergen: 'egg',
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:eggs?|ande)\\b`, 'gi'),
      new RegExp(`\\b(?:eggs?|ande)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\begg[\s-]+free\b/gi,
      /\beggs?\s+(?:allergy|allergen)\b/gi,
    ],
  },
  {
    allergen: 'shellfish',
    patterns: [
      new RegExp(`\\b${TRIGGER}\\s+(?:any\\s+)?(?:shellfish|prawns?|shrimp|crab|lobster|seafood|jhinga)\\b`, 'gi'),
      new RegExp(`\\b(?:shellfish|prawns?|shrimp|crab|lobster|seafood|jhinga)\\s+${HINGLISH_POSTFIX}\\b`, 'gi'),
      /\bshellfish[\s-]+free\b/gi,
      /\bshellfish\s+(?:allergy|allergen)\b/gi,
    ],
  },
];

function extractAllergens(text: string): { allergens: Allergen[]; stripped: string } {
  const found = new Set<Allergen>();
  let out = text;
  for (const entry of ALLERGEN_PATTERNS) {
    for (const re of entry.patterns) {
      re.lastIndex = 0;
      const matches = [...out.matchAll(re)];
      if (matches.length > 0) {
        found.add(entry.allergen);
        // "no nuts" (generic) also excludes peanuts to be safe.
        if (entry.alsoPeanut && matches.some((m) => /\bnuts?\b|almond|cashew|walnut|pistachio/i.test(m[0]) && !/tree\s*nuts?/i.test(m[0]))) {
          found.add('peanut');
        }
        out = out.replace(re, ' ');
      }
    }
  }
  return { allergens: [...found], stripped: out.replace(/\s+/g, ' ').trim() };
}

export function parseRequest(rawInput: string, profileDiet: Diet): ParsedRequest {
  const raw = rawInput.trim();
  const { name: namedRestaurant, cleaned } = extractNamedRestaurant(raw);
  // Run preference parsing on the text with the restaurant name removed, so names like
  // "Spice House 7" don't get misread as "spicy" or trigger a cuisine filter.
  const lowerRaw = cleaned.toLowerCase();
  const normalized = normalizeText(cleaned);

  const signals: string[] = [];

  // ── Budget ────────────────────────────────────────────────────────────────
  let maxTotal: number | undefined;
  let explicitBudget = false;
  const budgetRe = /\b(?:under|below|less\s+than|within|upto|up\s+to|max(?:imum)?|budget(?:\s+is|\s+of)?|around|about)\s+(?:rs\s*)?(\d{2,5})\b(?!\s*(?:min|mins|minute|minutes|km|kms|%))/gi;
  const budgetMatches = [...normalized.matchAll(budgetRe)];
  for (const m of budgetMatches) {
    const value = Number(m[1]);
    if (Number.isFinite(value) && value > 0) {
      maxTotal = maxTotal == null ? value : Math.min(maxTotal, value);
      explicitBudget = true;
    }
  }
  // Hinglish budget phrasing: "300 ke andar", "300 se kam", "300 tak", "300 rupees mein".
  const hindiBudgetRe = /\b(?:rs\s*)?(\d{2,5})\s*(?:ke\s+andar|se\s+kam|tak|rupees?\s+(?:mein|me))\b/gi;
  for (const m of normalized.matchAll(hindiBudgetRe)) {
    const value = Number(m[1]);
    if (Number.isFinite(value) && value > 0) {
      maxTotal = maxTotal == null ? value : Math.min(maxTotal, value);
      explicitBudget = true;
    }
  }

  // ── ETA ───────────────────────────────────────────────────────────────────
  let maxEtaMinutes: number | undefined;
  const etaRe = /(?:arrives?|arrive|deliver(?:ed|y)?|eta|get\s+it|within|in|under|less\s+than)?\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/gi;
  for (const m of normalized.matchAll(etaRe)) {
    const before = normalized.slice(Math.max(0, (m.index ?? 0) - 24), m.index ?? 0);
    if (/(arrive|deliver|eta|within|under|in|get it|less than)\s*$/i.test(before) || m[0].trim() !== m[1] + ' minutes') {
      const value = Number(m[1]);
      if (value > 0 && value <= 240) {
        maxEtaMinutes = maxEtaMinutes == null ? value : Math.min(maxEtaMinutes, value);
      }
    }
  }
  if (/\b(asap|fastest|quickest|hurry|jaldi|quick delivery)\b/i.test(lowerRaw)) {
    signals.push('speed');
  }

  // ── Quantity ──────────────────────────────────────────────────────────────
  let quantity = 1;
  let quantityExplicit = false;
  let qtyWorking = normalized
    .replace(budgetRe, ' ')
    .replace(etaRe, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Remove named restaurant text if it leaked into the normalized copy.
  if (namedRestaurant) {
    const re = new RegExp(namedRestaurant.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    qtyWorking = qtyWorking.replace(re, ' ');
  }
  // "for two", "for 2 people", "serves 2"
  const forQtyRe = /\b(?:for|serves?)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?:\s+(?:people|persons?|adults?|of us))?/gi;
  for (const m of qtyWorking.matchAll(forQtyRe)) {
    const n = parseCountToken(m[1]);
    if (n != null) {
      quantity = n;
      quantityExplicit = true;
      qtyWorking = qtyWorking.replace(m[0], ' ');
      break;
    }
  }
  // "10 paneer biryanis", "2x biryani", "3 plates of..."
  if (!quantityExplicit) {
    const foodAhead =
      '(?:[a-z]+\\s+){0,3}(?:paneer|biryani|dosa|idli|vada|upma|rice|noodles|manchurian|curry|chicken|mutton|prawn|fish|crab|salad|khichdi|chaat|bhel|puri|pav|dabeli|paratha|bhature|thali|dal|rogan|roll|brownie|jamun|rasmalai|custard|chikki|dessert|plate|plates|portion|portions|bowl|bowls|piece|pieces)';
    const numBeforeRe = new RegExp(`\\b(\\d{1,2})\\s*(?:x\\s+)?(?=${foodAhead}\\b)`, 'i');
    const m = qtyWorking.match(numBeforeRe);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 50) {
        quantity = n;
        quantityExplicit = true;
      }
    }
  }
  if (!quantityExplicit) {
    const wordBeforeRe =
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?=(?:[a-z]+\s+){0,2}(?:paneer|biryani|dosa|idli|vada|upma|rice|noodles|manchurian|curry|chicken|mutton|prawn|fish|crab|salad|khichdi|chaat|bhel|puri|pav|dabeli|paratha|bhature|thali|dal|rogan|roll|brownie|jamun|rasmalai|custard|chikki|dessert|plates?|portions?|bowls?|pieces?)\b)/i;
    const m = qtyWorking.match(wordBeforeRe);
    if (m) {
      const n = parseCountToken(m[1]);
      if (n != null) {
        quantity = n;
        quantityExplicit = true;
      }
    }
  }
  if (!quantityExplicit) {
    // Hinglish counts: "do paneer butter masala", "ek dosa" — avoid English "do you/we/they".
    const hindiWordBeforeRe =
      /\b(ek|do|teen|char|panch)\s+(?!(?:you|u|i|we|they|it|not|nahi)\b)(?=(?:[a-z]+\s+){0,2}(?:paneer|biryani|dosa|idli|vada|upma|rice|noodles|manchurian|curry|chicken|mutton|prawn|fish|crab|salad|khichdi|chaat|bhel|puri|pav|dabeli|paratha|bhature|thali|dal|rogan|roll|brownie|jamun|rasmalai|custard|chikki|dessert|plate|plates|portion|bowl|piece)\b)/i;
    const m = qtyWorking.match(hindiWordBeforeRe);
    if (m) {
      const n = parseCountToken(m[1]);
      if (n != null) {
        quantity = n;
        quantityExplicit = true;
      }
    }
  }

  // ── Spice ─────────────────────────────────────────────────────────────────
  let minSpiceLevel: number | undefined;
  let maxSpiceLevel: number | undefined;
  if (/\b(not\s+(?:too\s+)?spicy|no\s+spice|no\s+mirchi|not\s+spicy|mild|very\s+mild|kam\s+spicy|kam\s+mirchi|less\s+spice|low\s+spice|non[-\s]?spicy)\b/i.test(lowerRaw)) {
    maxSpiceLevel = /\b(not\s+spicy|no\s+spice|no\s+mirchi|non[-\s]?spicy)\b/i.test(lowerRaw) ? 1 : 2;
  } else if (/\b(less\s+spicy|less\s+spice|milder|kam\s+spicy|kam\s+mirchi|low\s+spice)\b/i.test(lowerRaw)) {
    maxSpiceLevel = 2;
  }
  if (/\b(medium\s+spice|medium\s+spicy|balanced\s+spice)\b/i.test(lowerRaw)) {
    minSpiceLevel = 2;
    maxSpiceLevel = 3;
  }
  if (/\b(very\s+spicy|extra\s+spicy|super\s+spicy|extra\s+hot|fiery|teekha|tikha|spicy|spice|mirchi)\b/i.test(lowerRaw)) {
    if (!/\b(less\s+spicy|less\s+spice|kam\s+spicy|kam\s+mirchi|no\s+spice|not\s+spicy|medium\s+spicy|low\s+spice)\b/i.test(lowerRaw)) {
      minSpiceLevel = /\b(very\s+spicy|extra\s+spicy|super\s+spicy|extra\s+hot|fiery)\b/i.test(lowerRaw) ? 4 : 3;
    }
  }

  // ── Allergens ─────────────────────────────────────────────────────────────
  const allergenResult = extractAllergens(normalized);
  const extraAllergens = [...allergenResult.allergens];
  let workingForFood = allergenResult.stripped;

  // ── Diet ──────────────────────────────────────────────────────────────────
  let requestedDiet: Diet | undefined;
  let vegan = false;
  if (/\b(vegan)\b/i.test(lowerRaw)) {
    requestedDiet = 'veg';
    vegan = true;
    if (!extraAllergens.includes('dairy')) extraAllergens.push('dairy');
    if (!extraAllergens.includes('egg')) extraAllergens.push('egg');
  } else if (/\bjain\b/i.test(lowerRaw)) {
    requestedDiet = 'jain';
  } else if (/\bnon[-\s]?veg(?:etarian)?\b/i.test(lowerRaw)) {
    requestedDiet = 'nonveg';
  } else if (/\b(vegetarian|pure\s+veg|veg\s+only|only\s+veg|veg)\b/i.test(lowerRaw)) {
    requestedDiet = 'veg';
  } else if (/\beggetarian\b/i.test(lowerRaw)) {
    requestedDiet = 'eggetarian';
  }
  const requestedDietStrict = Boolean(requestedDiet && requestedDiet !== profileDiet);

  // ── Cuisine / category ────────────────────────────────────────────────────
  const dessertRe = /\b(dessert|desserts|sweet|sweets|mithai|meetha|dessert[- ]only)\b/i;
  const lightRe = /\b(light|healthy|low[-\s]?cal(?:orie)?|diet\s+food|dietary|clean\s+meal)\b/i;
  let cuisine: string | undefined;
  let dessert = false;
  if (/\bchinese\b/i.test(lowerRaw)) cuisine = 'Chinese';
  else if (/\bsouth\s+indian\b/i.test(lowerRaw)) cuisine = 'South Indian';
  else if (/\bnorth\s+indian\b/i.test(lowerRaw)) cuisine = 'North Indian';
  else if (/\bstreet\s*food\b/i.test(lowerRaw)) cuisine = 'Street Food';
  else if (/\bseafood\b/i.test(lowerRaw)) cuisine = 'Seafood';
  else if (dessertRe.test(lowerRaw)) {
    cuisine = 'Desserts';
    dessert = true;
  }
  const light = lightRe.test(lowerRaw);
  const dinner = /\bdinner\b/i.test(lowerRaw);
  const lunch = /\blunch\b/i.test(lowerRaw);
  const breakfast = /\bbreakfast\b/i.test(lowerRaw);
  if (dessert && cuisine !== 'Desserts') dessert = false;

  // ── Dish query ────────────────────────────────────────────────────────────
  // Strip explicit restaurant / budget / eta / quantity spans from working copy.
  FOOD_REGEX.lastIndex = 0;
  const unitMatches: { text: string; index: number }[] = [];
  for (const m of workingForFood.matchAll(FOOD_REGEX)) {
    const phrase = m[1].toLowerCase();
    const index = m.index ?? 0;
    // Skip matches that overlap a previously selected multi-word match.
    if (unitMatches.some((u) => index >= u.index && index < u.index + u.text.length)) continue;
    unitMatches.push({ text: phrase, index });
  }
  unitMatches.sort((a, b) => a.index - b.index);
  const deduped: string[] = [];
  for (const u of unitMatches) {
    if (!deduped.includes(u.text)) deduped.push(u.text);
  }
  let dishQuery: string | undefined;
  if (deduped.length > 0) {
    // If all matches are a single phrase, use it; otherwise join them in order.
    dishQuery = deduped.join(' ');
    // Drop generic "dessert" words if any got captured (not in food list anyway).
  }
  // If a dessert word is the only category signal, don't let cuisine filter be overridden by light/etc.
  if (light && !dishQuery && !cuisine) cuisine = 'Healthy';

  // ── Restaurant / mode flags ───────────────────────────────────────────────
  const recommendOnly = /\b(whatever\s+(?:they|you)\s+recommend|chef'?s?\s+choice|surprise\s+me|you\s+(?:pick|choose|decide)|your\s+choice|recommend\s+(?:something|me\s+something|anything)|what\s+do\s+you\s+recommend|dealer'?s?\s+choice)\b/i.test(lowerRaw);
  const chefPick = /\b(whatever\s+(?:they|you)\s+recommend|chef'?s?\s+choice)\b/i.test(lowerRaw);

  // Light + a real dish/cuisine: "light salad" keeps dish query; "light jain lunch" -> Healthy cuisine.
  if (light && dishQuery) {
    signals.push('light');
  }

  let sortBy: ParsedRequest['sortBy'];
  if (/\b(cheapest|cheap|affordable|budget[-\s]?friendly|lowest\s+price|sasta)\b/i.test(lowerRaw)) sortBy = 'price';
  else if (/\b(fastest|quickest|asap|hurry|jaldi|quickest\s+delivery|earliest)\b/i.test(lowerRaw)) sortBy = 'eta';
  else if (/\b(best\s+rated|top\s+rated|highest\s+rated|best)\b/i.test(lowerRaw)) sortBy = 'rating';

  // ── Signals and ambiguity ─────────────────────────────────────────────────
  if (dishQuery) signals.push('dish');
  if (cuisine) signals.push('cuisine');
  if (namedRestaurant) signals.push('restaurant');
  if (recommendOnly) signals.push('recommend');
  if (minSpiceLevel != null || maxSpiceLevel != null) signals.push('spice');
  if (maxEtaMinutes != null) signals.push('eta');
  if (explicitBudget) signals.push('budget');
  if (allergenResult.allergens.length > 0 || vegan) signals.push('allergen');
  if (requestedDietStrict) signals.push('diet');
  if (dinner || lunch || breakfast) signals.push('meal');
  if (sortBy) signals.push('sort');
  if (light && cuisine) signals.push('light');

  const substantiveSignals = signals.filter((s) => s !== 'meal' && s !== 'sort');
  const ambiguous = substantiveSignals.length === 0 && !(namedRestaurant && chefPick);
  if (namedRestaurant && !signals.includes('restaurant')) signals.push('restaurant');

  const fallbackDishQuery = dishQuery && dishQuery.split(' ').length > 1 ? dishQuery.split(' ')[0] : undefined;

  return {
    raw,
    normalized,
    cuisine,
    dishQuery,
    fallbackDishQuery,
    requestedDiet,
    requestedDietStrict,
    extraAllergens: [...new Set(extraAllergens)],
    maxTotal,
    explicitBudget,
    maxEtaMinutes,
    minSpiceLevel,
    maxSpiceLevel,
    quantity,
    quantityExplicit,
    namedRestaurant,
    recommendOnly,
    dinner,
    lunch,
    breakfast,
    light,
    dessert,
    sortBy,
    ambiguous,
    signals,
  };
}

/** Detect numeric intent in short edit messages like "make it two", "double it", "one more". */
export function parseQuantityEdit(normalizedText: string): { kind: 'set' | 'double' | 'increment'; value: number } | null {
  const t = normalizedText.trim();
  if (/\bdouble\s+(it|that|them|the\s+order)?\b/i.test(t) || /\bdo\s+guna\b/i.test(t)) return { kind: 'double', value: 2 };
  if (/\b(one\s+more|add\s+one|ek\s+aur|ek\s+more)\b/i.test(t)) return { kind: 'increment', value: 1 };
  const setRe = new RegExp(
    `^(?:please\\s+)?(?:make\\s+(?:it|that|them)|change\\s+(?:it|that|the\\s+quantity)?\\s*to|set\\s+(?:it|that|the\\s+quantity)?\\s*to|i\\s+(?:want|will\\s+have|'ll\\s+have|would\\s+like)|give\\s+me|make\\s+it)\\s+(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\\s+(?:please|portions?|plates?|of\\s+(?:it|them|that)))?\\s*$`,
    'i',
  );
  const m = t.match(setRe);
  if (m) {
    const n = parseCountToken(m[1]);
    if (n != null) return { kind: 'set', value: n };
  }
  const pure = t.match(/^(?:please\\s+)?(?:make\\s+(?:it|that)\\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\\s+please)?$/i);
  if (pure) {
    const n = parseCountToken(pure[1]);
    if (n != null) return { kind: 'set', value: n };
  }
  const doBana = t.match(/\b(do|teen|char|panch)\s+(?:bana\s+do|kar\s+do)\b/i);
  if (doBana) {
    const n = parseCountToken(doBana[1]);
    if (n != null) return { kind: 'set', value: n };
  }
  return null;
}

export function isAffirmative(text: string): boolean {
  const t = normalizeText(text);
  if (!t) return false;
  if (/\b(but|wait|actually|however|instead|make it|swap|replace|remove|change|add|no|not|don'?t|nahi|nah|mat)\b/i.test(t)) return false;
  if (
    /^(yes|y|yeah|yep|yup|yea|ok|okay|okie|sure|confirm|confirmed|place( it| the order)?|order( it)?|go ahead|do it|proceed|book it|sounds good|looks good|fine|haan|haan ji|haanji|haan bhai|haan yaar|theek hai|thik hai|chal|chalega|bilkul|zaroor|please do|yes please|kar do|order kar do|place kar do)(\s+(please|it|the order|over budget|above budget|confirm|confirmed|place it|place the order|order it|go ahead|bhai|yaar|ji|kar do|order kar do))*$/i.test(
      t,
    )
  ) {
    return true;
  }
  return false;
}

export function isNegative(text: string): boolean {
  const t = normalizeText(text);
  if (!t) return false;
  return /^(no|nope|nah|nahi|nahin|na|naa|not now|no thanks|no thank you|don'?t|do not|don'?t order|cancel( it| that| this)?|stop|never ?mind|wait|mat karo|rehne do|nahi chahiye|cancel kar do|cancel order|cancel my order)(\s+(please|it|that|the order|my order|bhai|yaar|ji|kar do))?$/i.test(
    t,
  );
}

export function isGreeting(text: string): boolean {
  const t = normalizeText(text);
  if (t.length > 40) return false;
  const stripped = t.replace(/\b(hi|hello|hey|namaste|hola|yo|good morning|good afternoon|good evening|there|genie|twiggy)\b/g, '').replace(/\s+/g, ' ').trim();
  return stripped.length === 0 && /\b(hi|hello|hey|namaste|hola|yo|good morning|good afternoon|good evening)\b/i.test(t);
}

export function stripFormattingForSpeech(text: string): string {
  return text
    .replace(/[*_`#>]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/₹/g, ' rupees ')
    .replace(/\s+/g, ' ')
    .trim();
}
