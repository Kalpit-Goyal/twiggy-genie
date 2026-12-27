import { openDatabase, seedDataset } from '../src/db';
import { createUser } from '../src/auth';
import { CommerceService } from '../src/services/commerce';
import { ToolService } from '../src/tools';
const db = openDatabase(':memory:');
seedDataset(db, 'data/seed');
const user = createUser(db, { email: 't@example.com', password: 'password123', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
const commerce = new CommerceService(db, { simulatorStepMs: 50, confirmationTtlMs: 600000 });
const tools = new ToolService(commerce);
const r = tools.execute('search_restaurants', { query: 'something', min_spice_level: 3, max_price: 300, max_eta_minutes: 30, sort_by: 'relevance' }, user.id);
console.log('search', r.ok ? JSON.stringify((r.data.restaurants as any[]).map((x:any)=>[x.id,x.name,x.top_dishes[0].name,x.top_dishes[0].price,x.top_dishes[0].spice_level,x.top_dishes[0].eta_minutes])) : r.error);
const rNone = tools.execute('search_restaurants', { min_spice_level: 3, max_price: 300, max_eta_minutes: 30, sort_by: 'relevance' }, user.id);
if (rNone.ok) {
  const first = (rNone.data.restaurants as any[])[0];
  if (first) {
    const dish = first.top_dishes[0];
    console.log('picked', first.name, dish.id, dish.name, dish.price, dish.spice_level, dish.eta_minutes);
    const added = tools.execute('add_to_cart', { dish_id: dish.id, replace_cart: true }, user.id);
    console.log('add', added.ok, added.ok ? (added.data.items as any[]).map(i => i.name) : added.error);
    const prev = tools.execute('preview_order', {}, user.id);
    console.log('preview', prev.ok, prev.ok ? { id: (prev.data as any).confirmation_id, total: (prev.data as any).total } : prev.error);
    if (prev.ok) {
      const placed = tools.execute('place_order', { confirmation_id: (prev.data as any).confirmation_id }, user.id);
      console.log('place', placed.ok, placed.ok ? { id: placed.data.order_id, status: placed.data.status } : placed.error);
      if (placed.ok) {
        await new Promise(r => setTimeout(r, 70));
        commerce.advanceDueOrders();
        console.log('track', commerce.trackOrder(user.id, (placed as any).data.order_id).status);
      }
    }
  }
}
const u2 = createUser(db, { email: 't2@example.com', password: 'password123', diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru' });
const r2 = tools.execute('search_restaurants', { query: 'Spice House 7', city: 'Bengaluru' }, u2.id);
console.log('fallback', JSON.stringify(r2.ok ? (r2.data.restaurants as any[]).map((x:any)=>[x.id,x.name,x.resolved_from_query]) : r2));
