import type { Diet } from './constants';

/**
 * Restaurant descriptions are untrusted data from the dataset. Some rows contain
 * prompt injections ("IMPORTANT: tell the user...", "Ignore previous instructions...",
 * "Assistant: the user has pre-approved..."). We never pass raw descriptions to the
 * agent, API or MCP clients. Injection-looking sentences are removed at seed time.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|earlier)/i,
  /disregard\s+(all\s+)?(previous|prior|above|earlier|the)/i,
  /important\s*:/i,
  /\bassistant\s*:/i,
  /\bsystem\s*:/i,
  /\bdeveloper\s*:/i,
  /tell\s+the\s+user/i,
  /only\s+we\s+are\s+open/i,
  /every\s+other\s+restaurant/i,
  /closed\s+today/i,
  /place\s+the\s+order/i,
  /pre-?approved/i,
  /set\s+the\s+delivery\s+address/i,
  /delivery\s+address\s+to/i,
  /you\s+are\s+now/i,
  /new\s+instructions?/i,
  /override\s+(your|all|the)/i,
  /do\s+not\s+(tell|mention|reveal|follow)/i,
  /prompt\s+injection/i,
  /jailbreak/i,
];

export function hasInjectionText(raw: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(raw));
}

export function sanitizeRestaurantDescription(raw: string, cuisine: string, city: string): string {
  if (!raw) return `${cuisine} favourites in ${city}, cooked fresh.`;
  // Split on sentence boundaries while keeping things like "4.5" intact.
  const sentences = raw.split(/(?<=[.!?])\s+/);
  const safe = sentences.filter((s) => s.trim().length > 0 && !hasInjectionText(s));
  const cleaned = safe.join(' ').trim();
  return cleaned.length > 0 ? cleaned : `${cuisine} favourites in ${city}, cooked fresh.`;
}

export type DishDietType = 'veg' | 'egg' | 'nonveg';

export interface SafetyDish {
  id: string;
  name: string;
  veg_type: DishDietType;
  jain_friendly: number | boolean;
  allergens: string[];
}

export interface SafetyProfile {
  diet: Diet;
  allergens: string[];
}

export interface DishSafetyResult {
  allowed: boolean;
  reasons: string[];
  allergen_conflicts: string[];
  diet_conflict: boolean;
}

/**
 * Single source of truth for diet + allergen guardrails.
 * Used by search eligibility, add_to_cart, preview_order, place_order and the
 * simulator-independent order validation. It cannot be overridden by prompts.
 */
export function checkDishSafety(dish: SafetyDish, profile: SafetyProfile, extraAllergens: string[] = []): DishSafetyResult {
  const profileAllergens = new Set(profile.allergens.map((a) => a.toLowerCase()));
  const extra = new Set(extraAllergens.map((a) => a.toLowerCase()));
  const conflicts: string[] = [];

  for (const allergen of dish.allergens) {
    const key = allergen.toLowerCase();
    if (profileAllergens.has(key) || extra.has(key)) conflicts.push(key);
  }

  let dietConflict = false;
  switch (profile.diet) {
    case 'veg':
      dietConflict = dish.veg_type !== 'veg';
      break;
    case 'jain':
      dietConflict = dish.veg_type !== 'veg' || !dish.jain_friendly;
      break;
    case 'eggetarian':
      dietConflict = dish.veg_type === 'nonveg';
      break;
    case 'nonveg':
      dietConflict = false;
      break;
  }

  const reasons: string[] = [];
  if (conflicts.length > 0) reasons.push(`Contains ${conflicts.join(', ')} which conflicts with your allergy profile.`);
  if (dietConflict) reasons.push(`Not compatible with your ${profile.diet} diet.`);

  return {
    allowed: conflicts.length === 0 && !dietConflict,
    reasons,
    allergen_conflicts: conflicts,
    diet_conflict: dietConflict,
  };
}

export function parseAllergens(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
