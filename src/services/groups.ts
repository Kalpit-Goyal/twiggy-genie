import crypto from 'node:crypto';
import { getPublicProfile } from '../auth';
import { allRows, getRow, runSql, type Db } from '../db';
import { AppError } from '../errors';
import { checkDishSafety, parseAllergens } from '../safety';
import type { DishRow, RestaurantRow } from '../types';
import type { CartView, CommerceService } from './commerce';

const GROUP_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_QTY = 50;

interface GroupRow {
  id: string;
  host_user_id: string;
  restaurant_id: string;
  created_at: string;
  expires_at: number;
}

interface GroupItemRow {
  id: string;
  group_id: string;
  added_by_user_id: string | null;
  added_by_name: string;
  guest_key: string | null;
  dish_id: string;
  quantity: number;
  created_at: string;
}

export interface GroupItemView {
  id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  allergens: string[];
  spice_level: number;
  added_by_name: string;
  can_edit: boolean;
}

export interface GroupView {
  id: string;
  status: 'open' | 'expired';
  expires_at: string;
  is_host: boolean;
  host_name: string;
  host_diet: string;
  host_allergens: string[];
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    is_open: boolean;
  };
  items: GroupItemView[];
  item_count: number;
  subtotal: number;
  currency: 'INR';
  dishes: {
    id: string;
    name: string;
    price: number;
    veg_type: string;
    spice_level: number;
    allergens: string[];
    allowed_for_host: boolean;
    blocked_reasons: string[];
  }[];
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') throw new AppError('VALIDATION_ERROR', 'A display name is required.');
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 40) throw new AppError('VALIDATION_ERROR', 'Name must be 2–40 characters.');
  return name;
}

function cleanGuestKey(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) {
    throw new AppError('VALIDATION_ERROR', 'guest_key must be 8–64 letters, numbers, _ or -.');
  }
  return value;
}

export class GroupService {
  constructor(
    private readonly db: Db,
    private readonly commerce: CommerceService,
  ) {}

  create(hostUserId: string): GroupView {
    const cart = this.commerce.viewCart(hostUserId);
    if (!cart.restaurant || cart.items.length === 0) {
      throw new AppError('CART_EMPTY', 'Add at least one dish before sharing a group order.', 409);
    }
    if (!cart.restaurant_open) {
      throw new AppError('RESTAURANT_CLOSED', `${cart.restaurant.name} is closed, so friends can't add to this order.`, 409);
    }
    const host = getPublicProfile(this.db, hostUserId);
    const id = `grp_${crypto.randomBytes(12).toString('base64url')}`;
    const now = new Date();
    const expiresAt = now.getTime() + GROUP_TTL_MS;
    this.db.exec('BEGIN');
    try {
      runSql(
        this.db,
        `INSERT INTO group_orders (id, host_user_id, restaurant_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)`,
        id,
        hostUserId,
        cart.restaurant.id,
        now.toISOString(),
        expiresAt,
      );
      for (const item of cart.items) {
        runSql(
          this.db,
          `INSERT INTO group_items (id, group_id, added_by_user_id, added_by_name, guest_key, dish_id, quantity, created_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
          `gitm_${crypto.randomUUID()}`,
          id,
          hostUserId,
          host.name,
          item.dish_id,
          item.quantity,
          now.toISOString(),
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.get(id, hostUserId, null);
  }

  get(token: string, viewerUserId: string | null, guestKey: string | null = null): GroupView {
    const group = this.requireGroup(token);
    const host = getPublicProfile(this.db, group.host_user_id);
    const restaurant = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', group.restaurant_id);
    if (!restaurant) throw new AppError('NOT_FOUND', 'Restaurant for this group order is missing.', 404);
    const menu = this.commerce.getMenu(group.host_user_id, restaurant.id);
    const rows = allRows<GroupItemRow>(this.db, 'SELECT * FROM group_items WHERE group_id = ? ORDER BY created_at', group.id);
    const items = rows.map((row) => this.mapItem(row, group, viewerUserId, guestKey));
    const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
    const expired = group.expires_at <= Date.now();
    return {
      id: group.id,
      status: expired ? 'expired' : 'open',
      expires_at: new Date(group.expires_at).toISOString(),
      is_host: viewerUserId === group.host_user_id,
      host_name: host.name,
      host_diet: host.diet,
      host_allergens: host.allergens,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
        is_open: restaurant.is_open === 1,
      },
      items,
      item_count: items.reduce((sum, item) => sum + item.quantity, 0),
      subtotal,
      currency: 'INR',
      dishes: menu.dishes.map((dish) => ({
        id: dish.id,
        name: dish.name,
        price: dish.price,
        veg_type: dish.veg_type,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        allowed_for_host: dish.allowed_for_user,
        blocked_reasons: dish.blocked_reasons,
      })),
    };
  }

  addItem(
    token: string,
    input: { dish_id: unknown; quantity?: unknown; name?: unknown; guest_key?: unknown },
    actorUserId: string | null,
  ): GroupView {
    const group = this.requireOpen(token);
    const dishId = typeof input.dish_id === 'string' ? input.dish_id.trim() : '';
    if (!dishId) throw new AppError('VALIDATION_ERROR', 'dish_id is required.');
    const quantity = input.quantity == null ? 1 : Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) {
      throw new AppError('INVALID_QUANTITY', `quantity must be an integer between 1 and ${MAX_QTY}.`);
    }
    const guestKey = cleanGuestKey(input.guest_key);
    const dish = getRow<DishRow>(this.db, 'SELECT * FROM dishes WHERE id = ?', dishId);
    if (!dish) throw new AppError('NOT_FOUND', `Dish ${dishId} was not found.`, 404);
    if (dish.restaurant_id !== group.restaurant_id) {
      throw new AppError('CART_RESTAURANT_MISMATCH', 'Friends can only add dishes from the shared restaurant.', 409);
    }
    const restaurant = getRow<RestaurantRow>(this.db, 'SELECT * FROM restaurants WHERE id = ?', group.restaurant_id)!;
    if (!restaurant.is_open) {
      throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take more items.`, 409);
    }
    this.assertAllowed(group.host_user_id, dish, 'the host');
    let addedByName: string;
    let addedByUser: string | null = null;
    if (actorUserId) {
      const actor = getPublicProfile(this.db, actorUserId);
      this.assertAllowed(actorUserId, dish, actor.name);
      addedByName = actor.name;
      addedByUser = actorUserId;
    } else {
      addedByName = cleanName(input.name);
    }

    const existing = getRow<GroupItemRow>(
      this.db,
      `SELECT * FROM group_items WHERE group_id = ? AND dish_id = ? AND (
         (? IS NOT NULL AND added_by_user_id = ?) OR (? IS NULL AND guest_key IS NOT NULL AND guest_key = ?)
       )`,
      group.id,
      dish.id,
      addedByUser,
      addedByUser,
      addedByUser,
      guestKey,
    );
    if (existing) {
      const nextQty = existing.quantity + quantity;
      if (nextQty > MAX_QTY) throw new AppError('INVALID_QUANTITY', `A single dish can be added at most ${MAX_QTY} times.`);
      runSql(this.db, 'UPDATE group_items SET quantity = ? WHERE id = ?', nextQty, existing.id);
    } else {
      runSql(
        this.db,
        `INSERT INTO group_items (id, group_id, added_by_user_id, added_by_name, guest_key, dish_id, quantity, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        `gitm_${crypto.randomUUID()}`,
        group.id,
        addedByUser,
        addedByName,
        actorUserId ? null : guestKey,
        dish.id,
        quantity,
        new Date().toISOString(),
      );
    }
    return this.get(token, actorUserId, guestKey);
  }

  updateItem(token: string, itemId: string, quantity: unknown, actorUserId: string | null, guestKeyRaw: unknown): GroupView {
    const group = this.requireOpen(token);
    const guestKey = cleanGuestKey(guestKeyRaw);
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY) {
      throw new AppError('INVALID_QUANTITY', `quantity must be an integer between 0 and ${MAX_QTY}.`);
    }
    const row = this.requireEditableItem(group, itemId, actorUserId, guestKey);
    if (qty === 0) runSql(this.db, 'DELETE FROM group_items WHERE id = ?', row.id);
    else runSql(this.db, 'UPDATE group_items SET quantity = ? WHERE id = ?', qty, row.id);
    return this.get(token, actorUserId, guestKey);
  }

  importToHostCart(hostUserId: string, token: string): CartView {
    const group = this.requireOpen(token);
    if (group.host_user_id !== hostUserId) {
      throw new AppError('GROUP_FORBIDDEN', 'Only the host can pull a shared order into their cart.', 403);
    }
    const rows = allRows<GroupItemRow>(this.db, 'SELECT * FROM group_items WHERE group_id = ?', group.id);
    if (rows.length === 0) throw new AppError('CART_EMPTY', 'The shared order is empty.', 409);
    const totals = new Map<string, number>();
    for (const row of rows) totals.set(row.dish_id, (totals.get(row.dish_id) ?? 0) + row.quantity);
    for (const [dishId, quantity] of totals) {
      if (quantity > MAX_QTY) {
        throw new AppError('INVALID_QUANTITY', `Combined quantity for ${dishId} is above ${MAX_QTY}. Ask friends to reduce it.`);
      }
      const dish = getRow<DishRow>(this.db, 'SELECT * FROM dishes WHERE id = ?', dishId);
      if (!dish) throw new AppError('NOT_FOUND', `Dish ${dishId} is no longer available.`, 404);
      this.assertAllowed(hostUserId, dish, 'the host');
    }
    let first = true;
    for (const [dishId, quantity] of totals) {
      this.commerce.addToCart(hostUserId, { dish_id: dishId, quantity, mode: 'set', replace_cart: first });
      first = false;
    }
    return this.commerce.viewCart(hostUserId);
  }

  private requireGroup(token: string): GroupRow {
    if (!/^grp_[A-Za-z0-9_-]{8,}$/.test(token)) throw new AppError('GROUP_NOT_FOUND', 'That share link is not valid.', 404);
    const group = getRow<GroupRow>(this.db, 'SELECT * FROM group_orders WHERE id = ?', token);
    if (!group) throw new AppError('GROUP_NOT_FOUND', 'That share link is not valid.', 404);
    return group;
  }

  private requireOpen(token: string): GroupRow {
    const group = this.requireGroup(token);
    if (group.expires_at <= Date.now()) {
      throw new AppError('GROUP_EXPIRED', 'This share link has expired. Ask the host for a new one.', 410);
    }
    return group;
  }

  private requireEditableItem(group: GroupRow, itemId: string, actorUserId: string | null, guestKey: string | null): GroupItemRow {
    const row = getRow<GroupItemRow>(this.db, 'SELECT * FROM group_items WHERE id = ? AND group_id = ?', itemId, group.id);
    if (!row) throw new AppError('NOT_FOUND', 'That item is not on the shared order.', 404);
    const host = actorUserId === group.host_user_id;
    const owner = Boolean(row.added_by_user_id && actorUserId && row.added_by_user_id === actorUserId);
    const guest = Boolean(row.guest_key && guestKey && row.guest_key === guestKey);
    if (!host && !owner && !guest) {
      throw new AppError('GROUP_FORBIDDEN', 'You can only change items you added.', 403);
    }
    return row;
  }

  private assertAllowed(userId: string, dish: DishRow, who: string): void {
    const profile = getPublicProfile(this.db, userId);
    const safety = checkDishSafety(
      {
        id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        allergens: parseAllergens(dish.allergens),
      },
      { diet: profile.diet, allergens: profile.allergens },
    );
    if (safety.allowed) return;
    const code = safety.allergen_conflicts.length > 0 ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION';
    throw new AppError(code, `${dish.name} isn't allowed for ${who}: ${safety.reasons.join(' ')}`, 409, {
      dish_id: dish.id,
      reasons: safety.reasons,
    });
  }

  private mapItem(row: GroupItemRow, group: GroupRow, viewerUserId: string | null, guestKey: string | null): GroupItemView {
    const dish = getRow<DishRow>(this.db, 'SELECT * FROM dishes WHERE id = ?', row.dish_id)!;
    const canEdit =
      viewerUserId === group.host_user_id ||
      (row.added_by_user_id != null && viewerUserId === row.added_by_user_id) ||
      (row.guest_key != null && guestKey != null && row.guest_key === guestKey);
    return {
      id: row.id,
      dish_id: dish.id,
      name: dish.name,
      quantity: row.quantity,
      unit_price: dish.price,
      line_total: dish.price * row.quantity,
      veg_type: dish.veg_type,
      allergens: parseAllergens(dish.allergens),
      spice_level: dish.spice_level,
      added_by_name: row.added_by_name,
      can_edit: canEdit,
    };
  }
}
