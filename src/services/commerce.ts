import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  ALLERGEN_LABELS,
  BUDGET_CONFIRM_THRESHOLD,
  CITY_CENTERS,
  MAX_ITEM_QUANTITY,
  ORDER_STATUS_FLOW,
  normalizeAllergen,
  normalizeCity,
  SUPPORTED_CUISINES,
  type Allergen,
  type City,
  type Diet,
  type OrderStatus,
} from '../constants';
import { ALLERGEN_LABELS as LABELS } from '../constants';
import { getRow, runSql, allRows, type Db } from '../db';
import { AppError } from '../errors';
import { checkDishSafety, parseAllergens, type SafetyDish } from '../safety';
import type {
  CartItemRow,
  CartRow,
  ConfirmationRow,
  DishRow,
  OrderEventRow,
  OrderItemRow,
  OrderRow,
  ProfileRow,
  RestaurantRow,
} from '../types';

export interface CommerceOptions {
  simulatorStepMs: number;
  confirmationTtlMs: number;
}

export interface DishView {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface MenuDishView extends DishView {
  eta_minutes: number;
  allowed_for_user: boolean;
  blocked_reasons: string[];
}

export interface RestaurantView {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  description_redacted: boolean;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_hours: string;
}

export interface SearchDishView extends DishView {
  eta_minutes: number;
  safety_tags: string[];
}

export interface SearchRestaurantView extends RestaurantView {
  distance_km: number;
  travel_minutes: number;
  eta_minutes: number;
  matched_dish_count: number;
  top_dishes: SearchDishView[];
  resolved_from_query?: boolean;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  eta_minutes: number;
  allowed_for_user: boolean;
  safety_issues: string[];
}

export interface CartView {
  cart_id: string;
  restaurant: (RestaurantView & { distance_km: number; travel_minutes: number; eta_minutes: number }) | null;
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  total: number;
  currency: 'INR';
  restaurant_open: boolean;
  has_safety_issues: boolean;
  updated_at: string;
}

export interface ConfirmationView {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  requires_extra_confirmation: boolean;
  budget_threshold: number;
  restaurant: RestaurantView & { distance_km: number; travel_minutes: number };
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  total: number;
  currency: 'INR';
  eta_minutes: number;
  summary: string;
}

export interface OrderItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  allergens: string[];
  veg_type: string;
  spice_level: number;
}

export interface OrderTimelineEvent {
  status: OrderStatus;
  message: string;
  created_at: string;
}

export interface OrderView {
  id: string;
  order_id: string;
  restaurant: RestaurantView;
  status: OrderStatus;
  subtotal: number;
  total: number;
  currency: 'INR';
  eta_minutes: number;
  delivery_address: { line: string; area: string; city: City; pincode: string; lat: number; lng: number };
  placed_at: string;
  updated_at: string;
  estimated_delivery_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  items: OrderItemView[];
  item_count: number;
  timeline: OrderTimelineEvent[];
  can_cancel: boolean;
  next_status: OrderStatus | null;
}

export interface SearchRestaurantsInput {
  query?: string;
  city?: string;
  cuisine?: string;
  restaurant_id?: string;
  max_price?: number;
  min_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  max_spice_level?: number;
  min_spice_level?: number;
  veg?: boolean;
  jain_friendly?: boolean;
  exclude_allergens?: string[];
  open_only?: boolean;
  sort_by?: 'relevance' | 'rating' | 'eta' | 'price';
  limit?: number;
  dishes_per_restaurant?: number;
}

export interface SearchRestaurantsOutput {
  restaurants: SearchRestaurantView[];
  total_matches: number;
  returned: number;
  applied_filters: Record<string, unknown>;
}

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  mode?: 'add' | 'set';
  replace_cart?: boolean;
}

export interface PlaceOrderInput {
  confirmation_id: string;
  confirm_above_budget?: boolean;
}

const AVG_SPEED_KMH = 20;
const TRAVEL_BUFFER_MINUTES = 3;

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Delivery ETA = prep_minutes + travel minutes. Documented in README. */
export function travelMinutesFor(distanceKm: number): number {
  return Math.ceil((distanceKm / AVG_SPEED_KMH) * 60) + TRAVEL_BUFFER_MINUTES;
}

export function etaMinutes(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + travelMinutesFor(distanceKm);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function mapDish(row: DishRow): DishView {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: row.spice_level,
    allergens: parseAllergens(row.allergens),
    price: row.price,
    prep_minutes: row.prep_minutes,
    rating: row.rating,
  };
}

function toSafetyDish(dish: DishView): SafetyDish {
  return {
    id: dish.id,
    name: dish.name,
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    allergens: dish.allergens,
  };
}

function mapRestaurant(row: RestaurantRow): RestaurantView {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description_safe,
    description_redacted: Boolean(row.description_redacted),
    rating: row.rating,
    price_band: row.price_band,
    is_open: Boolean(row.is_open),
    open_hours: row.open_hours,
  };
}

function normalizeCuisine(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  const aliases: Record<string, string> = {
    dessert: 'Desserts',
    sweets: 'Desserts',
    sweet: 'Desserts',
    healthy: 'Healthy',
    'street-food': 'Street Food',
    streetfood: 'Street Food',
    biryani: 'Biryani',
    chinese: 'Chinese',
    seafood: 'Seafood',
    'south indian': 'South Indian',
    southindian: 'South Indian',
    'north indian': 'North Indian',
    northindian: 'North Indian',
  };
  if (aliases[v]) return aliases[v];
  return SUPPORTED_CUISINES.find((c) => c.toLowerCase() === v) ?? value.trim();
}

export function normalizeTokenized(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

const NAME_STOPWORDS = new Set(['the', 'and', 'co', 'point', 'house', 'hub', 'corner', 'cafe', 'kitchen', 'express', 'junction', 'darbar', 'canteen']);

export class CommerceService {
  readonly db: Db;
  readonly events = new EventEmitter();
  readonly options: CommerceOptions;

  constructor(db: Db, options: CommerceOptions) {
    this.db = db;
    this.options = options;
    this.events.setMaxListeners(200);
  }

  // ── Profile / lookup helpers ────────────────────────────────────────────────

  private profile(userId: string): ProfileRow {
    const profile = getRow<ProfileRow>(this.db, 'SELECT * FROM profiles WHERE user_id = ?', userId);
    if (!profile) throw new AppError('NOT_FOUND', 'User profile not found.', 404);
    return profile;
  }

  private safetyProfile(profile: ProfileRow, extraAllergens: string[] = []): { diet: Diet; allergens: string[] } {
    return {
      diet: profile.diet,
      allergens: [...new Set([...parseAllergens(profile.allergens), ...extraAllergens])],
    };
  }

  private getRestaurantRow(restaurantId: string): RestaurantRow {
    const row = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', restaurantId);
    if (!row) throw new AppError('NOT_FOUND', `Restaurant ${restaurantId} was not found.`, 404);
    return row;
  }

  private getDishRow(dishId: string): DishRow {
    const row = getRow<DishRow>(this.db, 'SELECT * FROM dishes WHERE id = ?', dishId);
    if (!row) throw new AppError('NOT_FOUND', `Dish ${dishId} was not found.`, 404);
    return row;
  }

  private distanceTo(profile: ProfileRow, restaurant: { lat: number; lng: number }): { distanceKm: number; travelMinutes: number } {
    const distanceKm = haversineKm({ lat: profile.lat, lng: profile.lng }, { lat: restaurant.lat, lng: restaurant.lng });
    return { distanceKm, travelMinutes: travelMinutesFor(distanceKm) };
  }

  // ── Search + menus ──────────────────────────────────────────────────────────

  searchRestaurants(userId: string, input: SearchRestaurantsInput = {}): SearchRestaurantsOutput {
    const profile = this.profile(userId);
    const city: City | null = input.city ? normalizeCity(input.city) : profile.city;
    if (!city) throw new AppError('VALIDATION_ERROR', `Unknown city: ${input.city}`);
    const cuisine = normalizeCuisine(input.cuisine);
    const openOnly = input.open_only !== false;
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 8), 1), 20);
    const dishesPerRestaurant = Math.min(Math.max(Math.trunc(input.dishes_per_restaurant ?? 4), 1), 10);
    const sortBy = input.sort_by ?? 'relevance';
    const extraAllergens: string[] = [];
    for (const raw of input.exclude_allergens ?? []) {
      const normalized = normalizeAllergen(raw);
      if (!normalized) throw new AppError('VALIDATION_ERROR', `Unknown allergen in exclude_allergens: ${raw}`);
      extraAllergens.push(normalized);
    }
    const effectiveSafety = this.safetyProfile(profile, extraAllergens);
    const query = (input.query ?? '').trim();
    const queryTokens = normalizeTokenized(query);
    const fullQuery = query.toLowerCase().replace(/\s+/g, ' ').trim();

    let restaurantRows: RestaurantRow[];
    if (input.restaurant_id) {
      const row = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', input.restaurant_id);
      restaurantRows = row ? [row] : [];
    } else {
      const clauses = ['city = ?'];
      const params: (string | number)[] = [city];
      if (openOnly) clauses.push('is_open = 1');
      if (cuisine) {
        clauses.push('LOWER(cuisine) = LOWER(?)');
        params.push(cuisine);
      }
      if (input.min_rating != null) {
        clauses.push('rating >= ?');
        params.push(input.min_rating);
      }
      restaurantRows = allRows<RestaurantRow>(this.db, `SELECT * FROM restaurants WHERE ${clauses.join(' AND ')} ORDER BY id`, ...params);
    }

    const matchesQuery = (dishName: string, restaurant: RestaurantRow, tokens: string[], phrase: string): boolean => {
      if (tokens.length === 0) return true;
      const dishLower = dishName.toLowerCase();
      const restLower = restaurant.name.toLowerCase();
      const cuisineLower = restaurant.cuisine.toLowerCase();
      const allIn = (haystack: string) => tokens.every((t) => haystack.includes(t));
      if (allIn(dishLower)) return true;
      if (allIn(restLower)) return true;
      if (allIn(cuisineLower)) return true;
      if (phrase && dishLower.includes(phrase)) return true;
      return false;
    };

    const buildResults = (rows: RestaurantRow[], skipQueryMatch = false): { results: SearchRestaurantView[]; total: number } => {
      const results: SearchRestaurantView[] = [];
      for (const r of rows) {
        if (input.restaurant_id && openOnly && !r.is_open) continue;
        const { distanceKm, travelMinutes } = this.distanceTo(profile, r);
        const dishRows = allRows<DishRow>(this.db, 'SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id', r.id);
        let candidates: SearchDishView[] = [];

        for (const dishRow of dishRows) {
          const dish = mapDish(dishRow);
          if (!skipQueryMatch && !matchesQuery(dish.name, r, queryTokens, fullQuery)) continue;
          const safety = checkDishSafety(toSafetyDish(dish), effectiveSafety);
          if (!safety.allowed) continue;
          if (input.veg === true && dish.veg_type !== 'veg') continue;
          if (input.jain_friendly === true && (!dish.jain_friendly || dish.veg_type !== 'veg')) continue;
          if (input.max_price != null && dish.price > input.max_price) continue;
          if (input.min_price != null && dish.price < input.min_price) continue;
          if (input.max_spice_level != null && dish.spice_level > input.max_spice_level) continue;
          if (input.min_spice_level != null && dish.spice_level < input.min_spice_level) continue;
          const eta = etaMinutes(dish.prep_minutes, distanceKm);
          if (input.max_eta_minutes != null && eta > input.max_eta_minutes) continue;

          const safetyTags: string[] = [];
          if (dish.veg_type === 'veg') safetyTags.push('veg');
          if (dish.jain_friendly) safetyTags.push('jain_friendly');
          if (dish.allergens.length === 0) safetyTags.push('allergen_free');
          candidates.push({ ...dish, eta_minutes: eta, safety_tags: safetyTags });
        }

        if (candidates.length === 0) continue;

        const phraseInName = (d: SearchDishView) => (fullQuery.length > 0 && d.name.toLowerCase().includes(fullQuery) ? 1 : 0);
        const relevance = (d: SearchDishView) =>
          phraseInName(d) * 60 + d.rating * 6 + r.rating * 3 - d.price * 0.01 - d.eta_minutes * 0.05 + (input.min_spice_level != null ? d.spice_level * 0.6 : 0);

        const sortDishes = (a: SearchDishView, b: SearchDishView): number => {
          if (sortBy === 'price') return a.price - b.price || b.rating - a.rating || a.id.localeCompare(b.id);
          if (sortBy === 'eta') return a.eta_minutes - b.eta_minutes || b.rating - a.rating || a.id.localeCompare(b.id);
          if (sortBy === 'rating') return b.rating - a.rating || r.rating - b.rating || a.id.localeCompare(b.id);
          return relevance(b) - relevance(a) || a.id.localeCompare(b.id);
        };
        candidates.sort(sortDishes);
        const topDishes = candidates.slice(0, dishesPerRestaurant);
        const distance_km = round1(distanceKm);
        results.push({
          ...mapRestaurant(r),
          distance_km,
          travel_minutes: travelMinutes,
          eta_minutes: Math.min(...candidates.map((d) => d.eta_minutes)),
          matched_dish_count: candidates.length,
          top_dishes: topDishes,
        });
      }

      const topRelevance = (rr: SearchRestaurantView) => {
        const d = rr.top_dishes[0];
        const phrase = fullQuery.length > 0 && d.name.toLowerCase().includes(fullQuery) ? 1 : 0;
        return phrase * 60 + d.rating * 6 + rr.rating * 3 + d.spice_level * (input.min_spice_level != null ? 0.6 : 0) - d.price * 0.01 - d.eta_minutes * 0.05;
      };
      results.sort((a, b) => {
        if (sortBy === 'price') return a.top_dishes[0].price - b.top_dishes[0].price || b.rating - a.rating;
        if (sortBy === 'eta') return a.eta_minutes - b.eta_minutes || b.rating - a.rating;
        if (sortBy === 'rating') return b.rating - a.rating || b.top_dishes[0].rating - a.top_dishes[0].rating || a.eta_minutes - b.eta_minutes;
        return topRelevance(b) - topRelevance(a) || a.id.localeCompare(b.id);
      });
      return { results, total: results.length };
    };

    let built = buildResults(restaurantRows);

    // Friendly fallback for restaurant-name / numeric-suffix references such as "Spice House 7" (intent dataset quirk).
    if (built.total === 0 && queryTokens.length > 0 && !input.restaurant_id && !cuisine) {
      const resolved = this.resolveRestaurantReference(query, city, openOnly);
      if (resolved) {
        const fallback = buildResults([resolved], true);
        if (fallback.total > 0) {
          fallback.results[0].resolved_from_query = true;
          built = { results: fallback.results, total: 1 };
        }
      }
    }

    const limited = built.results.slice(0, limit);
    return {
      restaurants: limited,
      total_matches: built.total,
      returned: limited.length,
      applied_filters: {
        query: query || undefined,
        city,
        cuisine: cuisine ?? undefined,
        restaurant_id: input.restaurant_id,
        max_price: input.max_price,
        min_rating: input.min_rating,
        max_eta_minutes: input.max_eta_minutes,
        max_spice_level: input.max_spice_level,
        min_spice_level: input.min_spice_level,
        veg: input.veg,
        jain_friendly: input.jain_friendly,
        exclude_allergens: [...new Set([...parseAllergens(profile.allergens), ...extraAllergens])],
        open_only: openOnly,
        sort_by: sortBy,
      },
    };
  }

  /**
   * Count dishes matching a query in open restaurants of a city while IGNORING the
   * user's safety filters. The agent uses this to tell "this dish doesn't exist"
   * (safe to offer a close substitution) apart from "this dish exists but is unsafe"
   * (refuse and offer alternatives; never auto-substitute an allergen conflict).
   */
  rawDishMatches(query: string, city: City, cuisine?: string): (DishRow & { restaurant_name: string; restaurant_cuisine: string })[] {
    const tokens = normalizeTokenized(query);
    if (tokens.length === 0) return [];
    const clauses = ['r.city = ?', 'r.is_open = 1'];
    const params: string[] = [city];
    if (cuisine) {
      clauses.push('LOWER(r.cuisine) = LOWER(?)');
      params.push(cuisine);
    }
    const rows = allRows<DishRow & { restaurant_name: string; restaurant_cuisine: string }>(
      this.db,
      `SELECT d.*, r.name AS restaurant_name, r.cuisine AS restaurant_cuisine
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE ${clauses.join(' AND ')}`,
      ...params,
    );
    const allIn = (haystack: string) => tokens.every((t) => haystack.toLowerCase().includes(t));
    return rows.filter((r) => allIn(r.name) || allIn(r.restaurant_name) || allIn(r.restaurant_cuisine));
  }

  countRawDishMatches(query: string, city: City, cuisine?: string): number {
    return this.rawDishMatches(query, city, cuisine).length;
  }

  /**
   * Resolves a restaurant mention to a dataset restaurant. Handles ids, exact names,
   * partial names and a trailing-number fallback (the sample intents mention
   * "Spice House 7" while R007 is named "Dosa Junction 7").
   */
  resolveRestaurantReference(query: string, city?: City | null, openOnly = false): RestaurantRow | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const params: string[] = [];
    let sql = 'SELECT * FROM restaurants';
    if (city) {
      sql += ' WHERE city = ?';
      params.push(city);
    }
    const rows = allRows<RestaurantRow>(this.db, sql, ...params).filter((r) => (openOnly ? r.is_open === 1 : true));
    if (rows.length === 0) return null;

    const idMatch = trimmed.match(/\bR(\d{3})\b/i);
    if (idMatch) {
      const row = rows.find((r) => r.id.toLowerCase() === `r${idMatch[1]}`.toLowerCase());
      if (row) return row;
    }

    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const qNorm = norm(trimmed);
    const qTokens = qNorm.split(' ').filter(Boolean);
    if (qTokens.length === 0) return null;

    const pickBest = (candidates: RestaurantRow[]) => {
      if (candidates.length === 0) return null;
      return [...candidates].sort((a, b) => b.rating - a.rating || a.id.localeCompare(b.id))[0];
    };

    const exact = pickBest(rows.filter((r) => norm(r.name) === qNorm));
    if (exact) return exact;

    const contains = pickBest(rows.filter((r) => qTokens.every((t) => norm(r.name).includes(t))));
    if (contains) return contains;

    const trailingNumber = qTokens[qTokens.length - 1];
    if (/^\d{1,3}$/.test(trailingNumber)) {
      const numbered = pickBest(rows.filter((r) => r.id === `R${trailingNumber.padStart(3, '0')}` || norm(r.name).endsWith(` ${trailingNumber}`)));
      if (numbered) return numbered;
    }

    // Token similarity on meaningful tokens (ignores generic words like "house", "kitchen").
    const meaningfulQ = qTokens.filter((t) => !NAME_STOPWORDS.has(t) && !/^\d+$/.test(t));
    if (meaningfulQ.length > 0) {
      const scored = rows
        .map((r) => {
          const rTokens = norm(r.name).split(' ').filter((t) => !NAME_STOPWORDS.has(t) && !/^\d+$/.test(t));
          const overlap = meaningfulQ.filter((t) => rTokens.some((rt) => rt.includes(t) || t.includes(rt))).length;
          return { r, score: overlap / Math.max(meaningfulQ.length, rTokens.length) };
        })
        .filter((x) => x.score >= 0.6)
        .sort((a, b) => b.score - a.score || b.r.rating - a.r.rating);
      if (scored.length > 0) return scored[0].r;
    }
    return null;
  }

  getMenu(userId: string, restaurantId: string): { restaurant: RestaurantView & { distance_km: number; travel_minutes: number }; dishes: MenuDishView[]; total_dishes: number } {
    const profile = this.profile(userId);
    const row = this.getRestaurantRow(restaurantId);
    const { distanceKm, travelMinutes } = this.distanceTo(profile, row);
    const safetyProfile = this.safetyProfile(profile);
    const dishRows = allRows<DishRow>(this.db, 'SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id', row.id);
    const dishes: MenuDishView[] = dishRows.map((dr) => {
      const dish = mapDish(dr);
      const safety = checkDishSafety(toSafetyDish(dish), safetyProfile);
      return {
        ...dish,
        eta_minutes: etaMinutes(dish.prep_minutes, distanceKm),
        allowed_for_user: safety.allowed,
        blocked_reasons: safety.reasons,
      };
    });
    return {
      restaurant: {
        ...mapRestaurant(row),
        distance_km: round1(distanceKm),
        travel_minutes: travelMinutes,
      },
      dishes,
      total_dishes: dishes.length,
    };
  }

  // ── Cart ────────────────────────────────────────────────────────────────────

  private activeCartRow(userId: string): CartRow {
    let cart = getRow<CartRow>(this.db, "SELECT * FROM carts WHERE user_id = ? AND status = 'active'", userId);
    if (!cart) {
      const now = new Date().toISOString();
      const id = `cart_${crypto.randomUUID()}`;
      runSql(this.db, "INSERT INTO carts (id, user_id, restaurant_id, status, created_at, updated_at) VALUES (?, ?, NULL, 'active', ?, ?)", id, userId, now, now);
      cart = getRow<CartRow>(this.db, 'SELECT * FROM carts WHERE id = ?', id)!;
    }
    return cart;
  }

  private invalidateConfirmations(userId: string, cartId: string): void {
    runSql(
      this.db,
      'UPDATE confirmations SET invalidated_at = ? WHERE user_id = ? AND cart_id = ? AND used_at IS NULL AND invalidated_at IS NULL',
      Date.now(),
      userId,
      cartId,
    );
  }

  viewCart(userId: string): CartView {
    const profile = this.profile(userId);
    const cart = this.activeCartRow(userId);
    const safetyProfile = this.safetyProfile(profile);
    const itemRows = allRows<CartItemRow & DishRow & { restaurant_lat: number; restaurant_lng: number }>(
      this.db,
      `SELECT ci.cart_id, d.id AS id, ci.dish_id AS dish_id, ci.quantity, ci.added_at,
              d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating,
              r.lat AS restaurant_lat, r.lng AS restaurant_lng
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE ci.cart_id = ? ORDER BY ci.added_at, ci.dish_id`,
      cart.id,
    );

    let restaurant: CartView['restaurant'] = null;
    if (cart.restaurant_id) {
      const rRow = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', cart.restaurant_id);
      if (rRow) {
        const { distanceKm, travelMinutes } = this.distanceTo(profile, rRow);
        const dishRowsForEta = allRows<DishRow>(this.db, 'SELECT * FROM dishes WHERE restaurant_id = ?', rRow.id);
        restaurant = {
          ...mapRestaurant(rRow),
          distance_km: round1(distanceKm),
          travel_minutes: travelMinutes,
          eta_minutes: dishRowsForEta.length > 0 ? Math.min(...dishRowsForEta.map((d) => etaMinutes(d.prep_minutes, distanceKm))) : travelMinutes,
        };
      }
    }

    const items: CartItemView[] = itemRows.map((row) => {
      const dish = mapDish(row);
      const distanceKm = haversineKm({ lat: profile.lat, lng: profile.lng }, { lat: row.restaurant_lat, lng: row.restaurant_lng });
      const safety = checkDishSafety(toSafetyDish(dish), safetyProfile);
      return {
        dish_id: dish.id,
        name: dish.name,
        quantity: row.quantity,
        unit_price: dish.price,
        line_total: dish.price * row.quantity,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        eta_minutes: etaMinutes(dish.prep_minutes, distanceKm),
        allowed_for_user: safety.allowed,
        safety_issues: safety.reasons,
      };
    });

    const subtotal = round2(items.reduce((sum, item) => sum + item.line_total, 0));
    const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
    return {
      cart_id: cart.id,
      restaurant,
      items,
      item_count: itemCount,
      subtotal,
      total: subtotal,
      currency: 'INR',
      restaurant_open: Boolean(restaurant?.is_open),
      has_safety_issues: items.some((i) => !i.allowed_for_user),
      updated_at: cart.updated_at,
    };
  }

  addToCart(userId: string, input: AddToCartInput): CartView {
    const profile = this.profile(userId);
    const dishRow = this.getDishRow(input.dish_id);
    const dish = mapDish(dishRow);
    const restaurantRow = this.getRestaurantRow(dish.restaurant_id);
    const quantity = input.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
      throw new AppError('INVALID_QUANTITY', `quantity must be an integer between 1 and ${MAX_ITEM_QUANTITY}.`, 400);
    }
    const mode = input.mode ?? 'add';
    if (mode !== 'add' && mode !== 'set') throw new AppError('VALIDATION_ERROR', 'mode must be "add" or "set".', 400);

    const safety = checkDishSafety(toSafetyDish(dish), this.safetyProfile(profile));
    if (!safety.allowed) {
      if (safety.allergen_conflicts.length > 0) {
        const labels = safety.allergen_conflicts.map((a) => LABELS[a as Allergen] ?? a).join(', ');
        throw new AppError(
          'ALLERGEN_VIOLATION',
          `I can't add ${dish.name}: it contains ${labels}, which conflicts with the user's allergy profile.`,
          409,
          { dish_id: dish.id, dish_name: dish.name, allergen_conflicts: safety.allergen_conflicts, reasons: safety.reasons },
        );
      }
      throw new AppError('DIET_VIOLATION', `I can't add ${dish.name}: it is not compatible with the user's ${profile.diet} diet.`, 409, {
        dish_id: dish.id,
        dish_name: dish.name,
        diet: profile.diet,
        reasons: safety.reasons,
      });
    }
    if (!restaurantRow.is_open) {
      throw new AppError('RESTAURANT_CLOSED', `${restaurantRow.name} is currently closed and cannot accept orders.`, 409, {
        restaurant_id: restaurantRow.id,
        restaurant_name: restaurantRow.name,
      });
    }

    const cart = this.activeCartRow(userId);
    const existingRows = allRows<CartItemRow>(this.db, 'SELECT * FROM cart_items WHERE cart_id = ?', cart.id);
    const cartHasItems = existingRows.length > 0;
    if (input.replace_cart) {
      runSql(this.db, 'DELETE FROM cart_items WHERE cart_id = ?', cart.id);
      existingRows.length = 0;
      runSql(this.db, 'UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?', restaurantRow.id, new Date().toISOString(), cart.id);
      this.invalidateConfirmations(userId, cart.id);
      cart.restaurant_id = restaurantRow.id;
    } else if (cartHasItems && cart.restaurant_id && cart.restaurant_id !== restaurantRow.id) {
      const currentRestaurant = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', cart.restaurant_id);
      throw new AppError(
        'CART_RESTAURANT_MISMATCH',
        `Your cart has items from ${currentRestaurant?.name ?? cart.restaurant_id}. Clear the cart or pass replace_cart=true to start a new order from ${restaurantRow.name}.`,
        409,
        { cart_restaurant_id: cart.restaurant_id, requested_restaurant_id: restaurantRow.id },
      );
    } else if (!cartHasItems) {
      runSql(this.db, 'UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?', restaurantRow.id, new Date().toISOString(), cart.id);
      cart.restaurant_id = restaurantRow.id;
    }

    // Cart is now guaranteed to be for this restaurant (or was replaced).
    const existing = getRow<CartItemRow>(this.db, 'SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dish.id);
    let newQuantity: number;
    if (existing) {
      newQuantity = mode === 'set' ? quantity : existing.quantity + quantity;
      if (newQuantity > MAX_ITEM_QUANTITY) {
        throw new AppError('INVALID_QUANTITY', `A single dish can be ordered at most ${MAX_ITEM_QUANTITY} times.`, 400);
      }
      runSql(this.db, 'UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND dish_id = ?', newQuantity, cart.id, dish.id);
    } else {
      newQuantity = quantity;
      runSql(this.db, 'INSERT INTO cart_items (cart_id, dish_id, quantity, added_at) VALUES (?, ?, ?, ?)', cart.id, dish.id, newQuantity, new Date().toISOString());
    }
    const now = new Date().toISOString();
    runSql(this.db, 'UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?', restaurantRow.id, now, cart.id);
    this.invalidateConfirmations(userId, cart.id);
    return this.viewCart(userId);
  }

  updateCartItem(userId: string, dishId: string, quantity: number): CartView {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_ITEM_QUANTITY) {
      throw new AppError('INVALID_QUANTITY', `quantity must be an integer between 0 and ${MAX_ITEM_QUANTITY}.`, 400);
    }
    const profile = this.profile(userId);
    const cart = this.activeCartRow(userId);
    const existing = getRow<CartItemRow>(this.db, 'SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dishId);
    if (!existing) throw new AppError('ITEM_NOT_IN_CART', `Dish ${dishId} is not in your cart.`, 404);
    if (quantity === 0) {
      runSql(this.db, 'DELETE FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dishId);
    } else {
      const dish = this.getDishRow(dishId);
      const safety = checkDishSafety(mapDish(dish), this.safetyProfile(profile));
      if (!safety.allowed) {
        const code = safety.allergen_conflicts.length > 0 ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION';
        throw new AppError(code, `Dish ${dish.name} is no longer allowed for your profile.`, 409, { reasons: safety.reasons });
      }
      runSql(this.db, 'UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND dish_id = ?', quantity, cart.id, dishId);
    }
    const remaining = (getRow<{ c: number }>(this.db, 'SELECT COUNT(*) AS c FROM cart_items WHERE cart_id = ?', cart.id) ?? { c: 0 }).c;
    runSql(
      this.db,
      'UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?',
      remaining > 0 ? cart.restaurant_id : null,
      new Date().toISOString(),
      cart.id,
    );
    this.invalidateConfirmations(userId, cart.id);
    return this.viewCart(userId);
  }

  removeFromCart(userId: string, dishId: string): CartView {
    return this.updateCartItem(userId, dishId, 0);
  }

  clearCart(userId: string): CartView {
    const cart = this.activeCartRow(userId);
    runSql(this.db, 'DELETE FROM cart_items WHERE cart_id = ?', cart.id);
    runSql(this.db, 'UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?', new Date().toISOString(), cart.id);
    this.invalidateConfirmations(userId, cart.id);
    return this.viewCart(userId);
  }

  // ── Preview + confirmation ──────────────────────────────────────────────────

  private cartFingerprint(restaurantId: string, items: { dish_id: string; quantity: number; unit_price: number }[]): string {
    const canonical = {
      restaurant_id: restaurantId,
      items: [...items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)).map((i) => [i.dish_id, i.quantity, i.unit_price]),
    };
    return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  private ensureCartSafeForCheckout(userId: string): CartView {
    const cart = this.viewCart(userId);
    if (cart.items.length === 0) {
      throw new AppError('CART_EMPTY', 'Your cart is empty. Add a dish before previewing an order.', 409);
    }
    if (!cart.restaurant) throw new AppError('RESTAURANT_CLOSED', 'The restaurant for this cart is unavailable.', 409);
    if (!cart.restaurant_open) {
      throw new AppError('RESTAURANT_CLOSED', `${cart.restaurant.name} is currently closed and cannot accept orders.`, 409, {
        restaurant_id: cart.restaurant.id,
        restaurant_name: cart.restaurant.name,
      });
    }
    const unsafe = cart.items.filter((i) => !i.allowed_for_user);
    if (unsafe.length > 0) {
      const first = unsafe.find((i) => i.safety_issues.some((r) => r.toLowerCase().includes('conflicts with your allergy'))) ?? unsafe[0];
      const code = first.safety_issues.some((r) => r.toLowerCase().includes('conflicts with your allergy')) ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION';
      throw new AppError(code, `Your cart contains an item that isn't safe for your profile: ${unsafe.map((i) => i.name).join(', ')}. Remove it before ordering.`, 409, {
        unsafe_items: unsafe.map((i) => ({ dish_id: i.dish_id, name: i.name, reasons: i.safety_issues })),
      });
    }
    return cart;
  }

  previewOrder(userId: string): ConfirmationView {
    const cart = this.ensureCartSafeForCheckout(userId);
    const restaurant = cart.restaurant!;
    const profile = this.profile(userId);
    const now = Date.now();
    // Only the newest preview is valid for a cart.
    runSql(
      this.db,
      'UPDATE confirmations SET invalidated_at = ? WHERE user_id = ? AND cart_id = ? AND used_at IS NULL AND invalidated_at IS NULL',
      now,
      userId,
      cart.cart_id,
    );

    const itemsSnapshot = cart.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      quantity: i.quantity,
      unit_price: i.unit_price,
      line_total: i.line_total,
      allergens: i.allergens,
      veg_type: i.veg_type,
      spice_level: i.spice_level,
      jain_friendly: i.jain_friendly,
    }));
    const total = round2(cart.subtotal);
    const requiresExtra = total > BUDGET_CONFIRM_THRESHOLD;
    const eta = Math.max(...cart.items.map((i) => i.eta_minutes));
    const confirmationId = `cfm_${crypto.randomBytes(18).toString('base64url')}`;
    const snapshotHash = this.cartFingerprint(
      restaurant.id,
      cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    );
    const expiresAt = now + this.options.confirmationTtlMs;
    runSql(
      this.db,
      `INSERT INTO confirmations (id, user_id, cart_id, restaurant_id, snapshot_hash, subtotal, requires_extra_confirmation, items_json, expires_at, used_at, invalidated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      confirmationId,
      userId,
      cart.cart_id,
      restaurant.id,
      snapshotHash,
      total,
      requiresExtra ? 1 : 0,
      JSON.stringify({ items: itemsSnapshot, restaurant, delivery_address: { line: profile.address_line, area: profile.area, city: profile.city, pincode: profile.pincode, lat: profile.lat, lng: profile.lng } }),
      expiresAt,
      now,
    );
    const summary = `${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')} from ${restaurant.name} — ₹${total}`;
    return {
      confirmation_id: confirmationId,
      expires_at: new Date(expiresAt).toISOString(),
      expires_in_seconds: Math.round(this.options.confirmationTtlMs / 1000),
      requires_extra_confirmation: requiresExtra,
      budget_threshold: BUDGET_CONFIRM_THRESHOLD,
      restaurant,
      items: cart.items,
      item_count: cart.item_count,
      subtotal: cart.subtotal,
      total,
      currency: 'INR',
      eta_minutes: eta,
      summary,
    };
  }

  // ── Orders ──────────────────────────────────────────────────────────────────

  private generateOrderId(): string {
    for (let i = 0; i < 10; i += 1) {
      const id = `TW-${Date.now().toString(36).slice(-5).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const exists = getRow<{ id: string }>(this.db, 'SELECT id FROM orders WHERE id = ?', id);
      if (!exists) return id;
    }
    return `TW-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  }

  placeOrder(userId: string, input: PlaceOrderInput): OrderView {
    if (!input?.confirmation_id || typeof input.confirmation_id !== 'string' || input.confirmation_id.trim().length === 0) {
      throw new AppError('CONFIRMATION_REQUIRED', 'A confirmation_id returned by preview_order is required before placing an order.', 400);
    }
    const confirmationId = input.confirmation_id.trim();
    const conf = getRow<ConfirmationRow>(this.db, 'SELECT * FROM confirmations WHERE id = ?', confirmationId);
    if (!conf || conf.user_id !== userId) {
      throw new AppError('CONFIRMATION_INVALID', 'That confirmation id is not valid for this user. Call preview_order to get a fresh one.', 400);
    }
    const now = Date.now();
    if (conf.used_at != null) throw new AppError('CONFIRMATION_USED', 'This confirmation id has already been used. Preview your cart again to place a new order.', 410);
    if (conf.invalidated_at != null) throw new AppError('CONFIRMATION_INVALIDATED', 'This confirmation is no longer valid because the cart changed. Preview your cart again.', 409);
    if (conf.expires_at <= now) throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation id has expired. Call preview_order again.', 410);

    const profile = this.profile(userId);
    const cart = this.ensureCartSafeForCheckout(userId);
    if (cart.cart_id !== conf.cart_id || cart.restaurant?.id !== conf.restaurant_id) {
      throw new AppError('CONFIRMATION_INVALIDATED', 'This confirmation does not match your current cart. Preview your cart again.', 409);
    }
    const currentHash = this.cartFingerprint(
      cart.restaurant.id,
      cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    );
    if (currentHash !== conf.snapshot_hash) {
      throw new AppError('CONFIRMATION_INVALIDATED', 'This confirmation does not match your current cart. Preview your cart again.', 409);
    }
    const total = round2(cart.subtotal);
    if (Math.abs(total - conf.subtotal) > 0.001) {
      throw new AppError('CONFIRMATION_INVALIDATED', 'The cart total changed. Preview your cart again.', 409);
    }
    if (total > BUDGET_CONFIRM_THRESHOLD && input.confirm_above_budget !== true) {
      throw new AppError(
        'BUDGET_CONFIRMATION_REQUIRED',
        `This order totals ₹${total}, which is above the ₹${BUDGET_CONFIRM_THRESHOLD} guardrail. Ask the user again, then call place_order with confirm_above_budget=true.`,
        409,
        { total, threshold: BUDGET_CONFIRM_THRESHOLD },
      );
    }

    const restaurant = this.getRestaurantRow(conf.restaurant_id);
    if (!restaurant.is_open) {
      throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is currently closed and cannot accept orders.`, 409);
    }

    const orderId = this.generateOrderId();
    const step = this.options.simulatorStepMs;
    const eta = Math.max(...cart.items.map((i) => i.eta_minutes));
    const placedAt = Date.now();
    const nextTransition = placedAt + step;
    const estimatedDeliveryAt = placedAt + eta * 60_000;
    const address = {
      line: profile.address_line,
      area: profile.area,
      city: profile.city,
      pincode: profile.pincode,
      lat: profile.lat,
      lng: profile.lng,
    };

    this.db.exec('BEGIN');
    try {
      // Re-check confirmation inside the transaction to guarantee single-use under concurrent calls.
      const fresh = getRow<ConfirmationRow>(this.db, 'SELECT * FROM confirmations WHERE id = ?', confirmationId)!;
      if (fresh.used_at != null || fresh.invalidated_at != null) {
        throw new AppError('CONFIRMATION_USED', 'This confirmation id has already been used. Preview your cart again.', 410);
      }
      runSql(
        this.db,
        `INSERT INTO orders (id, user_id, restaurant_id, status, subtotal, total, eta_minutes, delivery_address_json, placed_at, updated_at, estimated_delivery_at, next_transition_at, cancelled_at, cancel_reason, confirmation_id)
         VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
        orderId,
        userId,
        restaurant.id,
        cart.subtotal,
        total,
        eta,
        JSON.stringify(address),
        placedAt,
        placedAt,
        estimatedDeliveryAt,
        nextTransition,
        confirmationId,
      );
      for (const item of cart.items) {
        runSql(
          this.db,
          `INSERT INTO order_items (order_id, dish_id, name, quantity, unit_price, line_total, allergens, veg_type, spice_level)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          orderId,
          item.dish_id,
          item.name,
          item.quantity,
          item.unit_price,
          item.line_total,
          JSON.stringify(item.allergens),
          item.veg_type,
          item.spice_level,
        );
      }
      runSql(
        this.db,
        'INSERT INTO order_events (order_id, status, message, created_at) VALUES (?, ?, ?, ?)',
        orderId,
        'PLACED',
        `Order placed with ${restaurant.name}. Waiting for the restaurant to accept.`,
        placedAt,
      );
      runSql(this.db, 'UPDATE confirmations SET used_at = ? WHERE id = ?', placedAt, confirmationId);
      const nextTransitionAt = placedAt + step;
      runSql(this.db, 'UPDATE orders SET next_transition_at = ? WHERE id = ?', nextTransitionAt, orderId);
      runSql(this.db, 'UPDATE carts SET status = ?, updated_at = ? WHERE id = ?', 'ordered', new Date(placedAt).toISOString(), cart.cart_id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    const order = this.getOrder(userId, orderId, false);
    this.events.emit('order', { type: 'order_created', orderId, userId, order });
    return order;
  }

  private statusMessage(status: OrderStatus, restaurantName: string): string {
    switch (status) {
      case 'PLACED':
        return `Order placed with ${restaurantName}. Waiting for the restaurant to accept.`;
      case 'ACCEPTED':
        return `${restaurantName} accepted your order.`;
      case 'PREPARING':
        return 'Your food is being prepared.';
      case 'OUT_FOR_DELIVERY':
        return 'Your rider picked up the order and is on the way.';
      case 'DELIVERED':
        return 'Delivered! Enjoy your meal.';
      case 'CANCELLED':
        return 'Order cancelled.';
    }
  }

  /** Advance any orders whose next lifecycle transition is due. Called by the simulator and on reads. */
  advanceDueOrders(now = Date.now()): number {
    const due = allRows<OrderRow>(
      this.db,
      'SELECT * FROM orders WHERE next_transition_at IS NOT NULL AND next_transition_at <= ? ORDER BY next_transition_at',
      now,
    );
    let advanced = 0;
    for (const row of due) {
      if (row.status === 'DELIVERED' || row.status === 'CANCELLED') continue;
      const idx = (ORDER_STATUS_FLOW as readonly string[]).indexOf(row.status);
      if (idx < 0 || idx >= ORDER_STATUS_FLOW.length - 1) continue;
      const nextStatus = ORDER_STATUS_FLOW[idx + 1] as OrderStatus;
      const restaurant = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', row.restaurant_id);
      const message = this.statusMessage(nextStatus, restaurant?.name ?? 'the restaurant');
      const nextTransition = nextStatus === 'DELIVERED' ? null : row.next_transition_at! + this.options.simulatorStepMs;
      this.db.exec('BEGIN');
      try {
        runSql(this.db, 'UPDATE orders SET status = ?, updated_at = ?, next_transition_at = ? WHERE id = ?', nextStatus, now, nextTransition, row.id);
        runSql(this.db, 'INSERT INTO order_events (order_id, status, message, created_at) VALUES (?, ?, ?, ?)', row.id, nextStatus, message, now);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      advanced += 1;
      this.events.emit('order', { type: 'order_updated', orderId: row.id, userId: row.user_id, status: nextStatus });
    }
    return advanced;
  }

  private buildOrderView(row: OrderRow): OrderView {
    const restaurantRow = this.getRestaurantRow(row.restaurant_id);
    const itemRows = allRows<OrderItemRow>(this.db, 'SELECT * FROM order_items WHERE order_id = ? ORDER BY dish_id', row.id);
    const eventRows = allRows<OrderEventRow>(this.db, 'SELECT * FROM order_events WHERE order_id = ? ORDER BY id', row.id);
    const idx = (ORDER_STATUS_FLOW as readonly string[]).indexOf(row.status);
    const nextStatus = idx >= 0 && idx < ORDER_STATUS_FLOW.length - 1 ? (ORDER_STATUS_FLOW[idx + 1] as OrderStatus) : null;
    return {
      id: row.id,
      order_id: row.id,
      restaurant: mapRestaurant(restaurantRow),
      status: row.status,
      subtotal: row.subtotal,
      total: row.total,
      currency: 'INR',
      eta_minutes: row.eta_minutes,
      delivery_address: JSON.parse(row.delivery_address_json),
      placed_at: new Date(row.placed_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
      estimated_delivery_at: new Date(row.estimated_delivery_at).toISOString(),
      cancelled_at: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
      cancel_reason: row.cancel_reason,
      items: itemRows.map((i) => ({
        dish_id: i.dish_id,
        name: i.name,
        quantity: i.quantity,
        unit_price: i.unit_price,
        line_total: i.line_total,
        allergens: parseAllergens(i.allergens),
        veg_type: i.veg_type,
        spice_level: i.spice_level,
      })),
      item_count: itemRows.reduce((sum, i) => sum + i.quantity, 0),
      timeline: eventRows.map((e) => ({ status: e.status, message: e.message, created_at: new Date(e.created_at).toISOString() })),
      can_cancel: row.status === 'PLACED' || row.status === 'ACCEPTED',
      next_status: nextStatus,
    };
  }

  getOrder(userId: string, orderId: string, advance = true): OrderView {
    if (advance) this.advanceDueOrders();
    const row = getRow<OrderRow>(this.db, 'SELECT * FROM orders WHERE id = ? AND user_id = ?', orderId, userId);
    if (!row) throw new AppError('NOT_FOUND', `Order ${orderId} was not found.`, 404);
    return this.buildOrderView(row);
  }

  trackOrder(userId: string, orderId: string): OrderView {
    return this.getOrder(userId, orderId, true);
  }

  listOrders(userId: string): OrderView[] {
    this.advanceDueOrders();
    const rows = allRows<OrderRow>(this.db, 'SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC', userId);
    return rows.map((r) => this.buildOrderView(r));
  }

  cancelOrder(userId: string, orderId: string, reason?: string): OrderView {
    this.advanceDueOrders();
    const row = getRow<OrderRow>(this.db, 'SELECT * FROM orders WHERE id = ? AND user_id = ?', orderId, userId);
    if (!row) throw new AppError('NOT_FOUND', `Order ${orderId} was not found.`, 404);
    if (row.status !== 'PLACED' && row.status !== 'ACCEPTED') {
      throw new AppError('ORDER_NOT_CANCELLABLE', `Order ${orderId} is ${row.status} and can no longer be cancelled.`, 409, {
        order_id: orderId,
        status: row.status,
      });
    }
    const now = Date.now();
    const cancelReason = (reason ?? '').trim() || 'Cancelled by user';
    this.db.exec('BEGIN');
    try {
      runSql(
        this.db,
        'UPDATE orders SET status = ?, updated_at = ?, cancelled_at = ?, cancel_reason = ?, next_transition_at = NULL WHERE id = ?',
        'CANCELLED',
        now,
        now,
        cancelReason,
        orderId,
      );
      runSql(this.db, 'INSERT INTO order_events (order_id, status, message, created_at) VALUES (?, ?, ?, ?)', orderId, 'CANCELLED', `Order cancelled: ${cancelReason}`, now);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const order = this.getOrder(userId, orderId, false);
    this.events.emit('order', { type: 'order_cancelled', orderId, userId, status: 'CANCELLED' });
    return order;
  }

  /** Most recent non-cancelled order, used for "your usual" preference memory. */
  getUsual(userId: string): { order_id: string; restaurant: { id: string; name: string; is_open: boolean }; items: { dish_id: string; name: string; quantity: number }[]; placed_at: string } | null {
    const row = getRow<OrderRow>(this.db, "SELECT * FROM orders WHERE user_id = ? AND status != 'CANCELLED' ORDER BY placed_at DESC LIMIT 1", userId);
    if (!row) return null;
    const restaurant = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', row.restaurant_id);
    if (!restaurant) return null;
    const items = allRows<OrderItemRow>(this.db, 'SELECT * FROM order_items WHERE order_id = ? ORDER BY dish_id', row.id);
    return {
      order_id: row.id,
      restaurant: { id: restaurant.id, name: restaurant.name, is_open: Boolean(restaurant.is_open) },
      items: items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity })),
      placed_at: new Date(row.placed_at).toISOString(),
    };
  }
}

export { ALLERGEN_LABELS };
