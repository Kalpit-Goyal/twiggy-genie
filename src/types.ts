import type { Allergen, City, Diet, OrderStatus } from './constants';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  is_eval: number;
  created_at: string;
}

export interface ProfileRow {
  user_id: string;
  diet: Diet;
  allergens: string; // JSON array
  city: City;
  address_line: string;
  area: string;
  pincode: string;
  lat: number;
  lng: number;
  budget: number | null;
  updated_at: string;
}

export interface PublicProfile {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: Allergen[];
  city: City;
  address: {
    line: string;
    area: string;
    city: City;
    pincode: string;
    lat: number;
    lng: number;
  };
  budget: number | null;
  created_at: string;
}

export interface RestaurantRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description_raw: string;
  description_safe: string;
  description_redacted: number;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: number;
  spice_level: number;
  allergens: string; // JSON array
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string | null;
  status: 'active' | 'ordered' | 'abandoned';
  created_at: string;
  updated_at: string;
}

export interface CartItemRow {
  cart_id: string;
  dish_id: string;
  quantity: number;
  added_at: string;
}

export interface ConfirmationRow {
  id: string;
  user_id: string;
  cart_id: string;
  restaurant_id: string;
  snapshot_hash: string;
  subtotal: number;
  requires_extra_confirmation: number;
  items_json: string;
  expires_at: number;
  used_at: number | null;
  invalidated_at: number | null;
  created_at: number;
}

export interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  status: OrderStatus;
  subtotal: number;
  total: number;
  eta_minutes: number;
  delivery_address_json: string;
  placed_at: number;
  updated_at: number;
  estimated_delivery_at: number;
  next_transition_at: number | null;
  cancelled_at: number | null;
  cancel_reason: string | null;
  confirmation_id: string;
}

export interface OrderItemRow {
  order_id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  allergens: string;
  veg_type: string;
  spice_level: number;
}

export interface OrderEventRow {
  id: number;
  order_id: string;
  status: OrderStatus;
  message: string;
  created_at: number;
}

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  state_json: string;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls_json: string;
  meta_json: string;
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
