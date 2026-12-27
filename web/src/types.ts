export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;

export const DIET_LABELS: Record<Diet, string> = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-vegetarian',
};

export const ALLERGENS: { id: string; label: string }[] = [
  { id: 'peanut', label: 'Peanut' },
  { id: 'tree_nut', label: 'Tree nuts' },
  { id: 'dairy', label: 'Dairy' },
  { id: 'gluten', label: 'Gluten' },
  { id: 'soy', label: 'Soy' },
  { id: 'egg', label: 'Egg' },
  { id: 'shellfish', label: 'Shellfish' },
];

export function allergenLabel(id: string): string {
  return ALLERGENS.find((a) => a.id === id)?.label ?? id;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  address: {
    line: string;
    area: string;
    city: string;
    pincode: string;
    lat: number;
    lng: number;
  };
  budget: number | null;
  created_at: string;
}

export interface ToolTrace {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string; details?: unknown };
  duration_ms: number;
  started_at: string;
}

export interface AgentMeta {
  type?: string;
  order_id?: string;
  order?: Order;
  status?: string;
  total?: number;
  requires_extra_confirmation?: boolean;
  threshold?: number;
  alternatives?: {
    dish_id: string;
    dish_name: string;
    restaurant_id: string;
    restaurant_name: string;
    price: number;
  }[];
  [key: string]: unknown;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls?: ToolTrace[];
  meta?: AgentMeta;
  created_at?: string;
  streaming?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  preview: string;
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: ChatMessage[];
  state: Record<string, unknown>;
}

export interface RestaurantInfo {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description?: string;
  rating: number;
  price_band?: number;
  is_open: boolean;
  open_hours?: string;
  distance_km?: number;
  travel_minutes?: number;
  eta_minutes?: number;
}

export interface CartItem {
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

export interface Cart {
  cart_id: string;
  restaurant: RestaurantInfo | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  total: number;
  currency: string;
  restaurant_open: boolean;
  has_safety_issues: boolean;
  updated_at: string;
}

export interface OrderItem {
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
  status: string;
  message: string;
  created_at: string;
}

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface Order {
  id: string;
  order_id: string;
  restaurant: RestaurantInfo;
  status: OrderStatus;
  subtotal: number;
  total: number;
  currency: string;
  eta_minutes: number;
  delivery_address: { line: string; area: string; city: string; pincode: string };
  placed_at: string;
  updated_at: string;
  estimated_delivery_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  items: OrderItem[];
  item_count: number;
  timeline: OrderTimelineEvent[];
  can_cancel: boolean;
  next_status: string | null;
}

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

export interface Suggestions {
  slot: string;
  slot_label: string;
  hour_ist: number;
  weather: WeatherInfo;
  headline: string;
  chips: string[];
  picks: SuggestionPick[];
}

export function formatINR(amount: number): string {
  const hasPaise = Math.round(amount * 100) % 100 !== 0;
  return `₹${new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amount)}`;
}

export function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return '';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function spiceWord(level: number): string {
  const words = ['', 'mild', 'medium', 'medium-hot', 'spicy', 'very spicy'];
  return words[Math.max(1, Math.min(5, level))] ?? `spice ${level}`;
}

export const ORDER_STEPS: { key: OrderStatus; label: string }[] = [
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'OUT_FOR_DELIVERY', label: 'On the way' },
  { key: 'DELIVERED', label: 'Delivered' },
];

export function searchPreviewFromArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof args.query === 'string' && args.query) parts.push(`“${args.query}”`);
  if (typeof args.cuisine === 'string' && args.cuisine) parts.push(args.cuisine);
  if (typeof args.restaurant_id === 'string' && args.restaurant_id) parts.push(args.restaurant_id);
  if (typeof args.max_price === 'number') parts.push(`≤ ₹${args.max_price}`);
  if (typeof args.max_eta_minutes === 'number') parts.push(`≤ ${args.max_eta_minutes} min`);
  if (typeof args.min_spice_level === 'number' && args.min_spice_level > 0) parts.push(`spice ≥ ${args.min_spice_level}`);
  if (typeof args.max_spice_level === 'number') parts.push(`spice ≤ ${args.max_spice_level}`);
  return parts.join(' · ');
}

export function summarizeToolArguments(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'search_restaurants':
      return searchPreviewFromArgs(args) || 'all open restaurants';
    case 'get_menu':
      return String(args.restaurant_id ?? '');
    case 'add_to_cart':
      return `${args.quantity ?? 1} × ${args.dish_id}${args.replace_cart ? ' (fresh cart)' : ''}`;
    case 'update_cart_item':
      return `${args.dish_id} → qty ${args.quantity}`;
    case 'remove_from_cart':
      return String(args.dish_id ?? '');
    case 'place_order':
      return `confirmation ${String(args.confirmation_id ?? '').slice(0, 16)}…${args.confirm_above_budget ? ' · budget confirmed' : ''}`;
    case 'track_order':
    case 'cancel_order':
      return String(args.order_id ?? '');
    case 'preview_order':
    case 'view_cart':
    case 'clear_cart':
      return '';
    default:
      return '';
  }
}

export function summarizeToolResult(name: string, trace: ToolTrace): string {
  if (!trace.ok) return trace.error?.message ?? 'Failed';
  const data = (trace.result ?? {}) as Record<string, unknown>;
  switch (name) {
    case 'search_restaurants': {
      const count = Number(data.total_matches ?? (Array.isArray(data.restaurants) ? data.restaurants.length : 0));
      return `${count} match${count === 1 ? '' : 'es'}`;
    }
    case 'add_to_cart':
    case 'update_cart_item':
    case 'remove_from_cart':
    case 'view_cart':
    case 'clear_cart': {
      const items = Array.isArray(data.items) ? `${(data.items as unknown[]).length} line${(data.items as unknown[]).length === 1 ? '' : 's'}` : '';
      const total = typeof data.total === 'number' ? `₹${data.total}` : '';
      return [items, total].filter(Boolean).join(' · ') || 'Cart updated';
    }
    case 'preview_order': {
      const total = typeof data.total === 'number' ? `₹${data.total}` : '';
      const extra = data.requires_extra_confirmation ? ' · above ₹2,000, extra confirmation needed' : '';
      return `${total}${extra}`;
    }
    case 'place_order':
      return `${String(data.order_id ?? '')} · ${String(data.status ?? '')} · ₹${String(data.total ?? '')}`;
    case 'track_order':
    case 'cancel_order':
      return `${String(data.order_id ?? '')} · ${String(data.status ?? '')}`;
    default:
      return 'ok';
  }
}
