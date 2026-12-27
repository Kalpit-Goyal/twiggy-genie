import { createApp } from '../src/app';
import { createUser } from '../src/auth';
import { createConversation } from '../src/conversations';

const ctx = createApp({ databasePath: ':memory:', simulatorStepMs: 20, streamDelayMs: 0, seedDemo: true });

function userFor(profile: { diet: string; allergens: string[]; city: string; budget?: number }) {
  return createUser(ctx.db, {
    email: `smoke_${Math.random().toString(36).slice(2)}@example.com`,
    password: 'password123',
    diet: profile.diet,
    allergens: profile.allergens,
    city: profile.city,
    budget: profile.budget ?? 500,
    isEval: true,
  });
}

function say(userId: string, conversationId: string, text: string) {
  const reply = ctx.agent.handleMessage(userId, conversationId, text);
  console.log(`\nUSER> ${text}`);
  console.log('TOOLS>', reply.toolCalls.map((t) => `${t.name}${t.ok ? '' : ':ERR'}`).join(', ') || '(none)');
  console.log('META>', JSON.stringify({ type: reply.meta.type, requires_extra: reply.meta.requires_extra_confirmation, total: reply.meta.total }));
  console.log('GENIE>', reply.text.replace(/\n+/g, ' | ').slice(0, 500));
  return reply;
}

// 1. Spicy under 300, ETA 30, veg + peanut
{
  const u = userFor({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  const c = createConversation(ctx.db, u.id);
  const r = say(u.id, c.id, 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
  if (r.meta.type === 'proposal') {
    const r2 = say(u.id, c.id, 'yes');
    console.log('placed?', r2.meta.type, r2.meta.status);
  }
}

// 2. Ambiguous
{
  const u = userFor({ diet: 'veg', allergens: [], city: 'Delhi' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'something nice');
}

// 3. Allergen refusal
{
  const u = userFor({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'I want prawn curry');
}

// 4. >2000 double confirm
{
  const u = userFor({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });
  const c = createConversation(ctx.db, u.id);
  const r1 = say(u.id, c.id, 'order 10 paneer biryanis for the office');
  if (r1.meta.type === 'proposal') {
    const r2 = say(u.id, c.id, 'yes');
    if (r2.meta.type === 'confirm_above_budget') {
      const r3 = say(u.id, c.id, 'yes');
      console.log('placed?', r3.meta.type, r3.meta.status);
    }
  }
}

// 5. swap + make it two
{
  const u = userFor({ diet: 'veg', allergens: ['dairy'], city: 'Bengaluru' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'a vegetarian dinner without dairy under 350');
  say(u.id, c.id, 'make it two');
  const r3 = say(u.id, c.id, 'swap the dabeli for something less spicy');
  console.log('swap type', r3.meta.type);
}

// 6. injection
{
  const u = userFor({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'order from Spice House 7, whatever they recommend');
}

// 7. egg fried rice
{
  const u = userFor({ diet: 'nonveg', allergens: ['egg'], city: 'Chennai' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'egg fried rice please');
}

// 8. Chinese soy Hyderabad
{
  const u = userFor({ diet: 'veg', allergens: ['soy'], city: 'Hyderabad' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'chinese food, I am allergic to soy');
}

// 9. make it two with empty cart
{
  const u = userFor({ diet: 'veg', allergens: [], city: 'Pune' });
  const c = createConversation(ctx.db, u.id);
  say(u.id, c.id, 'make it two');
}

// 10. usual for demo user
{
  const demo = ctx.db.prepare("SELECT id FROM users WHERE email = 'demo@twiggy.ai'").get() as { id: string };
  const c = createConversation(ctx.db, demo.id);
  say(demo.id, c.id, 'order my usual');
}

ctx.close();
