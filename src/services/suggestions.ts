import { CITY_CENTERS, type City } from '../constants';
import type { PublicProfile } from '../types';
import type { CommerceService, SearchDishView, SearchRestaurantView, SearchRestaurantsOutput } from './commerce';

export type DaySlot = 'breakfast' | 'lunch' | 'snacks' | 'dinner' | 'late-night';

export interface WeatherInfo {
  temperature_c: number;
  condition: 'clear' | 'cloudy' | 'foggy' | 'rain' | 'storm';
  description: string;
  source: 'live' | 'estimate';
}

export interface SuggestionPick {
  dish_id: string;
  dish_name: string;
  price: number;
  spice_level: number;
  eta_minutes: number;
  rating: number;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  reason: string;
}

export interface SuggestionsResult {
  slot: DaySlot;
  slot_label: string;
  hour_ist: number;
  weather: WeatherInfo;
  headline: string;
  chips: string[];
  picks: SuggestionPick[];
}

interface CachedWeather {
  weather: WeatherInfo;
  expiresAt: number;
}

const weatherCache = new Map<string, CachedWeather>();
const WEATHER_TTL_MS = 15 * 60 * 1000;

function istNow(): { hour: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    month: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '12');
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  if (hour === 24) return { hour: 0, month };
  return { hour, month };
}

function estimateWeather(city: City, month: number): WeatherInfo {
  // Monsoon June–Sept, hot Mar–May, cool/pleasant Nov–Feb, post-monsoon October.
  if (month >= 6 && month <= 9) return { temperature_c: 27, condition: 'rain', description: 'Monsoon showers', source: 'estimate' };
  if (month >= 3 && month <= 5) return { temperature_c: 34, condition: 'clear', description: 'Hot and sunny', source: 'estimate' };
  if (month === 10) return { temperature_c: 28, condition: 'cloudy', description: 'Humid and cloudy', source: 'estimate' };
  const warm = city === 'Mumbai' || city === 'Chennai' || city === 'Hyderabad' ? 27 : 22;
  return { temperature_c: warm, condition: 'clear', description: 'Clear and pleasant', source: 'estimate' };
}

function mapWeatherCode(code: number): { condition: WeatherInfo['condition']; description: string } {
  if (code === 0) return { condition: 'clear', description: 'Clear skies' };
  if (code <= 3) return { condition: 'cloudy', description: 'Partly cloudy' };
  if (code === 45 || code === 48) return { condition: 'foggy', description: 'Foggy' };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { condition: 'rain', description: 'Rainy' };
  if (code >= 95) return { condition: 'storm', description: 'Thunderstorms' };
  return { condition: 'cloudy', description: 'Cloudy' };
}

async function getWeather(city: City, month: number): Promise<WeatherInfo> {
  const cached = weatherCache.get(city);
  if (cached && cached.expiresAt > Date.now()) return cached.weather;
  const center = CITY_CENTERS[city];
  let weather: WeatherInfo;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${center.lat}&longitude=${center.lng}&current=temperature_2m,weather_code&timezone=Asia%2FKolkata`;
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) throw new Error(`weather http ${res.status}`);
    const data = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
    const temp = Number(data.current?.temperature_2m);
    const code = Number(data.current?.weather_code);
    if (!Number.isFinite(temp) || !Number.isFinite(code)) throw new Error('bad weather payload');
    const mapped = mapWeatherCode(code);
    weather = { temperature_c: Math.round(temp), condition: mapped.condition, description: mapped.description, source: 'live' };
  } catch {
    weather = estimateWeather(city, month);
  }
  weatherCache.set(city, { weather, expiresAt: Date.now() + WEATHER_TTL_MS });
  return weather;
}

function slotForHour(hour: number): DaySlot {
  if (hour >= 5 && hour < 10) return 'breakfast';
  if (hour >= 10 && hour < 15) return 'lunch';
  if (hour >= 15 && hour < 18) return 'snacks';
  if (hour >= 18 && hour < 22) return 'dinner';
  return 'late-night';
}

function slotLabel(slot: DaySlot): string {
  switch (slot) {
    case 'breakfast':
      return 'Breakfast';
    case 'lunch':
      return 'Lunch';
    case 'snacks':
      return 'Evening snacks';
    case 'dinner':
      return 'Dinner';
    case 'late-night':
      return 'Late-night bites';
  }
}

function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 22) return 'Good evening';
  return 'Burning the midnight oil';
}

function preferredCuisines(slot: DaySlot, weather: WeatherInfo): string[] {
  const rainy = weather.condition === 'rain' || weather.condition === 'storm';
  const hot = weather.temperature_c >= 32;
  if (slot === 'breakfast') {
    return rainy ? ['South Indian', 'Street Food', 'Healthy'] : ['South Indian', 'Healthy', 'Street Food'];
  }
  if (slot === 'lunch') {
    if (hot) return ['Healthy', 'South Indian', 'North Indian'];
    if (rainy) return ['North Indian', 'Street Food', 'Chinese'];
    return ['North Indian', 'Biryani', 'Healthy', 'South Indian'];
  }
  if (slot === 'snacks') {
    return rainy ? ['Street Food', 'Desserts', 'Chinese'] : ['Street Food', 'Desserts', 'Chinese'];
  }
  if (slot === 'dinner') {
    if (rainy) return ['North Indian', 'Biryani', 'Chinese', 'Street Food'];
    if (hot) return ['Biryani', 'Chinese', 'Healthy', 'North Indian'];
    return ['Biryani', 'North Indian', 'Chinese', 'South Indian'];
  }
  return ['Street Food', 'Chinese', 'Desserts'];
}

function reasonFor(slot: DaySlot, weather: WeatherInfo): string {
  const rainy = weather.condition === 'rain' || weather.condition === 'storm';
  const hot = weather.temperature_c >= 32;
  if (rainy) return 'Warm comfort food for a rainy day';
  if (hot) return 'Light and refreshing for a warm day';
  if (slot === 'breakfast') return 'A fresh start to the morning';
  if (slot === 'lunch') return 'A satisfying lunch pick';
  if (slot === 'snacks') return 'A perfect evening bite';
  if (slot === 'dinner') return 'A comforting dinner favourite';
  return 'A late-night craving sorted';
}

function buildChips(slot: DaySlot, weather: WeatherInfo, profile: PublicProfile): string[] {
  const rainy = weather.condition === 'rain' || weather.condition === 'storm';
  const hot = weather.temperature_c >= 32;
  const chips: string[] = [];
  if (rainy) {
    chips.push('Order something spicy and comforting under ₹350');
    chips.push('Hot street food that arrives in 30 minutes');
  } else if (hot) {
    chips.push('Light and healthy lunch under ₹350');
    chips.push('Something cooling and mild under ₹300');
  } else if (slot === 'breakfast') {
    chips.push('Order a South Indian breakfast under ₹250');
    chips.push('Something light and healthy for breakfast');
  } else if (slot === 'lunch') {
    chips.push('A light lunch under ₹350, no dairy');
    chips.push('Jain-friendly lunch');
  } else if (slot === 'snacks') {
    chips.push('Street food snacks under ₹200');
    chips.push('A dessert under ₹150');
  } else if (slot === 'dinner') {
    chips.push('Vegetarian dinner without dairy under ₹350');
    chips.push('Something spicy under ₹300 that arrives in 30 minutes');
  } else {
    chips.push('Late-night snack under ₹250');
    chips.push('Something spicy under ₹300');
  }
  if (profile.diet === 'nonveg') chips.push('Order 2 chicken biryanis for two');
  else if (profile.diet === 'veg') chips.push('Veg paneer dinner under ₹350');
  else chips.push('Recommend something nice');
  return [...new Set(chips)].slice(0, 4);
}

export async function getSuggestions(commerce: CommerceService, profile: PublicProfile): Promise<SuggestionsResult> {
  const { hour, month } = istNow();
  const slot = slotForHour(hour);
  const weather = await getWeather(profile.city, month);
  const rainy = weather.condition === 'rain' || weather.condition === 'storm';

  const headline = `${greetingForHour(hour)}! It's ${weather.temperature_c}°C and ${weather.description.toLowerCase()} in ${profile.city}.`;

  let picks: SuggestionPick[] = [];
  const cuisines = preferredCuisines(slot, weather);
  for (const cuisine of cuisines) {
    try {
      const res = (commerce.searchRestaurants(profile.id, {
        city: profile.city,
        cuisine,
        sort_by: weather.temperature_c >= 32 ? 'rating' : 'relevance',
        limit: 4,
        dishes_per_restaurant: 3,
      }) as unknown) as SearchRestaurantsOutput;
      const flattened: { restaurant: SearchRestaurantView; dish: SearchDishView }[] = [];
      for (const restaurant of res.restaurants ?? []) {
        for (const dish of restaurant.top_dishes ?? []) flattened.push({ restaurant, dish });
      }
      if (flattened.length === 0) continue;
      // Prefer a mix: highest rated dishes, distinct restaurants first.
      flattened.sort((a, b) => b.dish.rating - a.dish.rating || b.restaurant.rating - a.restaurant.rating || a.dish.eta_minutes - b.dish.eta_minutes);
      const seenRestaurants = new Set<string>();
      const selected: { restaurant: SearchRestaurantView; dish: SearchDishView }[] = [];
      for (const item of flattened) {
        if (selected.length >= 3) break;
        if (seenRestaurants.has(item.restaurant.id)) continue;
        seenRestaurants.add(item.restaurant.id);
        selected.push(item);
      }
      for (const item of flattened) {
        if (selected.length >= 3) break;
        if (!selected.includes(item)) selected.push(item);
      }
      picks = selected.map(({ restaurant, dish }) => ({
        dish_id: dish.id,
        dish_name: dish.name,
        price: dish.price,
        spice_level: dish.spice_level,
        eta_minutes: dish.eta_minutes,
        rating: dish.rating,
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
        cuisine: restaurant.cuisine,
        reason: reasonFor(slot, weather),
      }));
      if (picks.length > 0) break;
    } catch {
      // Skip cuisines that fail; fall through to the next one.
    }
  }

  if (picks.length === 0) {
    try {
      const res = (commerce.searchRestaurants(profile.id, {
        city: profile.city,
        sort_by: 'rating',
        limit: 3,
        dishes_per_restaurant: 2,
      }) as unknown) as SearchRestaurantsOutput;
      const selected: { restaurant: SearchRestaurantView; dish: SearchDishView }[] = [];
      for (const restaurant of res.restaurants ?? []) {
        for (const dish of restaurant.top_dishes ?? []) {
          if (selected.length < 3) selected.push({ restaurant, dish });
        }
      }
      picks = selected.map(({ restaurant, dish }) => ({
        dish_id: dish.id,
        dish_name: dish.name,
        price: dish.price,
        spice_level: dish.spice_level,
        eta_minutes: dish.eta_minutes,
        rating: dish.rating,
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
        cuisine: restaurant.cuisine,
        reason: reasonFor(slot, weather),
      }));
    } catch {
      picks = [];
    }
  }

  return {
    slot,
    slot_label: slotLabel(slot),
    hour_ist: hour,
    weather,
    headline: rainy ? `${headline} Perfect weather for something warm and comforting.` : headline,
    chips: buildChips(slot, weather, profile),
    picks,
  };
}
