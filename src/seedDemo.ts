import { getRow, runSql, type Db } from './db';
import { createUser } from './auth';
import { parseAllergens } from './safety';
import type { DishRow, ProfileRow, RestaurantRow } from './types';

export const DEMO_EMAIL = 'demo@twiggy.ai';
export const DEMO_PASSWORD = 'demo1234';

/**
 * Creates a ready-to-explore demo account with one delivered past order so
 * preference memory ("your usual from Chaat Hub 1?") works out of the box.
 */
export function ensureDemoUser(db: Db): void {
  const existing = getRow<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', DEMO_EMAIL);
  if (existing) return;

  const user = createUser(db, {
    email: DEMO_EMAIL,
    password: DEMO_PASSWORD,
    name: 'Aarav Sharma',
    diet: 'nonveg',
    allergens: [],
    city: 'Bengaluru',
    budget: 600,
    address: { line: '42, 3rd Cross, Indiranagar', area: 'Indiranagar', pincode: '560038' },
  });

  const profile = getRow<ProfileRow>(db, 'SELECT * FROM profiles WHERE user_id = ?', user.id)!;
  const restaurant = getRow<RestaurantRow>(db, "SELECT * FROM restaurants WHERE id = 'R001'");
  if (!restaurant) return;
  const dishIds = ['D0001', 'D0006'];
  const dishes = dishIds
    .map((id) => getRow<DishRow>(db, 'SELECT * FROM dishes WHERE id = ?', id))
    .filter((d): d is DishRow => Boolean(d));
  if (dishes.length === 0) return;

  const placedAt = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const orderId = 'TW-DEMO01';
  const total = dishes.reduce((sum, d) => sum + d.price, 0);
  const eta = 28;
  db.exec('BEGIN');
  try {
    runSql(
      db,
      `INSERT INTO orders (id, user_id, restaurant_id, status, subtotal, total, eta_minutes, delivery_address_json, placed_at, updated_at, estimated_delivery_at, next_transition_at, cancelled_at, cancel_reason, confirmation_id)
       VALUES (?, ?, ?, 'DELIVERED', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'seed-demo-order')`,
      orderId,
      user.id,
      restaurant.id,
      total,
      total,
      eta,
      JSON.stringify({
        line: profile.address_line,
        area: profile.area,
        city: profile.city,
        pincode: profile.pincode,
        lat: profile.lat,
        lng: profile.lng,
      }),
      placedAt,
      placedAt + 40 * 60 * 1000,
      placedAt + eta * 60 * 1000,
    );
    for (const d of dishes) {
      runSql(
        db,
        `INSERT INTO order_items (order_id, dish_id, name, quantity, unit_price, line_total, allergens, veg_type, spice_level)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        orderId,
        d.id,
        d.name,
        d.price,
        d.price,
        JSON.stringify(parseAllergens(d.allergens)),
        d.veg_type,
        d.spice_level,
      );
    }
    const events: [string, string, number][] = [
      ['PLACED', `Order placed with ${restaurant.name}. Waiting for the restaurant to accept.`, placedAt],
      ['ACCEPTED', `${restaurant.name} accepted your order.`, placedAt + 60_000],
      ['PREPARING', 'Your food is being prepared.', placedAt + 5 * 60_000],
      ['OUT_FOR_DELIVERY', 'Your rider picked up the order and is on the way.', placedAt + 18 * 60_000],
      ['DELIVERED', 'Delivered! Enjoy your meal.', placedAt + 28 * 60_000],
    ];
    for (const [status, message, ts] of events) {
      runSql(db, 'INSERT INTO order_events (order_id, status, message, created_at) VALUES (?, ?, ?, ?)', orderId, status, message, ts);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
