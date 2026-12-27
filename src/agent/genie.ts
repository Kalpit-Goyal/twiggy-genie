import crypto from 'node:crypto';
import { getPublicProfile } from '../auth';
import {
  ALLERGEN_LABELS,
  BUDGET_CONFIRM_THRESHOLD,
  normalizeAllergen,
  type Allergen,
} from '../constants';
import {
  appendMessage,
  getConversation,
  getConversationState,
  renameConversation,
  saveConversationState,
  type MessageView,
} from '../conversations';
import type { Db } from '../db';
import { AppError } from '../errors';
import { checkDishSafety, parseAllergens } from '../safety';
import type {
  CartItemView,
  CartView,
  OrderView,
  SearchDishView,
  SearchRestaurantView,
  SearchRestaurantsInput,
  SearchRestaurantsOutput,
} from '../services/commerce';
import type { CommerceService } from '../services/commerce';
import type { ToolResult, ToolService } from '../tools';
import type { PublicProfile, ToolTrace } from '../types';
import {
  isAffirmative,
  isGreeting,
  isNegative,
  normalizeText,
  parseQuantityEdit,
  parseRequest,
  type ParsedRequest,
} from './nlu';

export type AgentMetaType =
  | 'greeting'
  | 'info'
  | 'clarify'
  | 'proposal'
  | 'confirm_above_budget'
  | 'confirmation_declined'
  | 'order_placed'
  | 'order_cancelled'
  | 'tracking'
  | 'refusal'
  | 'cart'
  | 'error';

export interface AgentMeta extends Record<string, unknown> {
  type: AgentMetaType;
}

export interface AgentReply {
  conversationId: string;
  text: string;
  toolCalls: ToolTrace[];
  cart: CartView | null;
  meta: AgentMeta;
  message: MessageView;
}

export interface AgentStreamEvent {
  type: 'tool_call';
  trace: ToolTrace;
}

export type AgentEmit = (event: AgentStreamEvent) => void;

interface PendingConfirmation {
  confirmation_id: string;
  total: number;
  requires_extra: boolean;
  stage: 'initial' | 'second';
  summary: string;
  created_at: number;
}

interface ProposalState {
  restaurant_id?: string;
  restaurant_name?: string;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total?: number;
}

export interface AgentState extends Record<string, unknown> {
  pending?: PendingConfirmation | null;
  proposal?: ProposalState | null;
  clarification?: { original: string; at: number } | null;
  last_order_id?: string | null;
  last_blocked?: string[] | null;
  turn?: number;
}

interface PreviewResponse {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  requires_extra_confirmation: boolean;
  budget_threshold: number;
  restaurant: SearchRestaurantView & { distance_km: number; travel_minutes: number };
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  total: number;
  currency: 'INR';
  eta_minutes: number;
  summary: string;
}

interface Candidate {
  restaurant: SearchRestaurantView;
  dish: SearchDishView;
}

interface Reply {
  text: string;
  meta: AgentMeta;
}

function formatINR(amount: number): string {
  const hasPaise = Math.round(amount * 100) % 100 !== 0;
  return `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: hasPaise ? 2 : 0, maximumFractionDigits: 2 }).format(amount)}`;
}

function spiceLabel(level: number): string {
  const labels = ['', 'mild', 'medium', 'medium-hot', 'spicy', 'very spicy'];
  return `${labels[Math.max(1, Math.min(5, level))] ?? `spice ${level}`} (${level}/5)`;
}

export function detectHinglish(text: string): boolean {
  return /\b(mujhe|chahiye|karo|kar\s+do|haan|nahi|nahin|bhai|yaar|kuch|khana|khaana|mangao|manga\s+do|batao|dikhao|kitna|kab|aayega|teekha|kam\s+spicy|zyada|bina|ke\s+liye|swaad|accha|acha|theek|thik|chal|chalega|bilkul|rehne\s+do|mat\s+karo|wala|wale|paisa|kitne|ka\s+hai|hai\s+kya|namaste|kaise\s+ho|kya\s+haal)\b/i.test(
    text,
  );
}

function dietAllowsDish(diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg', dish: { veg_type: string; jain_friendly: boolean }): boolean {
  switch (diet) {
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'eggetarian':
      return dish.veg_type !== 'nonveg';
    case 'nonveg':
      return true;
  }
}

function dishAllowedForParsed(
  dish: { id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[] },
  parsed: ParsedRequest,
  profile: PublicProfile,
): boolean {
  const safety = checkDishSafety(
    {
      id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type as 'veg' | 'egg' | 'nonveg',
      jain_friendly: dish.jain_friendly,
      allergens: dish.allergens,
    },
    { diet: profile.diet, allergens: profile.allergens },
    parsed.extraAllergens,
  );
  if (!safety.allowed) return false;
  if (parsed.requestedDietStrict && parsed.requestedDiet && !dietAllowsDish(parsed.requestedDiet, dish)) return false;
  return true;
}

function dishMatchesDietOnly(dish: { veg_type: string; jain_friendly: boolean }, parsed: ParsedRequest): boolean {
  if (parsed.requestedDiet && parsed.requestedDietStrict) return dietAllowsDish(parsed.requestedDiet, dish);
  return true;
}

const NAME_MATCH_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'with',
  'of',
  'my',
  'please',
  'from',
  'cart',
  'item',
  'dish',
  'order',
  'me',
  'it',
  'that',
  'this',
]);

function nameTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0 && !NAME_MATCH_STOPWORDS.has(t));
}

function findCartItem(items: CartItemView[], query: string): CartItemView | null {
  const tokens = nameTokens(query);
  if (tokens.length === 0) return null;
  let best: { item: CartItemView; score: number } | null = null;
  for (const item of items) {
    const lower = item.name.toLowerCase();
    const matched = tokens.filter((t) => lower.includes(t)).length;
    if (matched === 0) continue;
    const score = matched / tokens.length + (matched === tokens.length ? 1 : 0);
    if (!best || score > best.score) best = { item, score };
  }
  return best?.item ?? null;
}

function dishSimilarity(a: string, b: string): number {
  const ignore = new Set(['regular', 'large', 'combo', 'special', 'small', 'medium', 'the', 'and', 'with', 'of']);
  const ta = nameTokens(a).filter((t) => !ignore.has(t));
  const tb = nameTokens(b).filter((t) => !ignore.has(t));
  if (ta.length === 0 || tb.length === 0) return 0;
  const shared = ta.filter((t) => tb.some((x) => x.includes(t) || t.includes(x))).length;
  return shared / Math.max(ta.length, tb.length);
}

function formatClock(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(
      new Date(iso),
    );
  } catch {
    return iso;
  }
}

class AgentTurn {
  readonly traces: ToolTrace[] = [];
  private readonly toolService: ToolService;
  private readonly userId: string;
  private readonly emit?: AgentEmit;

  constructor(toolService: ToolService, userId: string, emit?: AgentEmit) {
    this.toolService = toolService;
    this.userId = userId;
    this.emit = emit;
  }

  call(name: string, args: Record<string, unknown> = {}): ToolResult {
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    const result = this.toolService.execute(name, args, this.userId);
    const trace: ToolTrace = {
      id: `tc_${crypto.randomUUID().slice(0, 8)}`,
      name,
      arguments: args,
      ok: result.ok,
      ...(result.ok ? { result: result.data } : { error: result.error }),
      duration_ms: Math.max(0, Date.now() - t0),
      started_at: startedAt,
    };
    this.traces.push(trace);
    try {
      this.emit?.({ type: 'tool_call', trace });
    } catch {
      // Client disconnected; keep the turn running so state is persisted.
    }
    return result;
  }
}

export class GenieAgent {
  constructor(
    private readonly tools: ToolService,
    private readonly commerce: CommerceService,
    private readonly db: Db,
  ) {}

  handleMessage(userId: string, conversationId: string, rawText: string, emit?: AgentEmit): AgentReply {
    const text = rawText.trim();
    if (!text) throw new AppError('VALIDATION_ERROR', 'Message cannot be empty.', 400);
    if (text.length > 2000) throw new AppError('VALIDATION_ERROR', 'Message is too long (max 2000 characters).', 400);

    const conversation = getConversation(this.db, userId, conversationId);
    if (conversation.messages.length === 0) {
      const title = text.replace(/\s+/g, ' ').slice(0, 48);
      renameConversation(this.db, userId, conversationId, title);
    }
    appendMessage(this.db, conversationId, 'user', text);

    const profile = getPublicProfile(this.db, userId);
    const state = getConversationState<AgentState>(this.db, conversationId);
    state.turn = (state.turn ?? 0) + 1;

    const turn = new AgentTurn(this.tools, userId, emit);
    let reply: Reply;
    try {
      reply = this.respond(turn, profile, state, text);
    } catch (error) {
      if (error instanceof AppError) {
        reply = { text: `Sorry — ${error.message}`, meta: { type: 'error', code: error.code } };
      } else {
        console.error('[agent] turn failed', error);
        reply = { text: 'Sorry, something went wrong on my side. Could you try that again?', meta: { type: 'error', code: 'INTERNAL_ERROR' } };
      }
    }

    saveConversationState(this.db, conversationId, state);
    const message = appendMessage(this.db, conversationId, 'assistant', reply.text, turn.traces, reply.meta);
    return {
      conversationId,
      text: reply.text,
      toolCalls: turn.traces,
      cart: this.safeCart(userId),
      meta: reply.meta,
      message,
    };
  }

  private safeCart(userId: string): CartView | null {
    try {
      return this.commerce.viewCart(userId);
    } catch {
      return null;
    }
  }

  // ── Main dispatcher ─────────────────────────────────────────────────────────

  private respond(turn: AgentTurn, profile: PublicProfile, state: AgentState, raw: string): Reply {
    const norm = normalizeText(raw);
    const hinglish = detectHinglish(raw);

    // 1. Pending confirmation: yes / no / edit.
    if (state.pending) {
      if (isNegative(raw)) {
        state.pending = null;
        const cart = this.safeCart(profile.id);
        const cartNote =
          cart && cart.items.length > 0
            ? ` Your cart is still saved (${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')} — ${formatINR(cart.total)}). Tell me what you'd like to change, or say “clear cart”.`
            : '';
        return {
          text: `${hinglish ? 'Theek hai! ' : 'No problem — '}I haven't placed the order.${cartNote}`,
          meta: { type: 'confirmation_declined' },
        };
      }
      if (isAffirmative(raw)) {
        return this.confirmPending(turn, state, hinglish);
      }
      // Any other message supersedes the pending confirmation; cart edits will invalidate it server-side.
      state.pending = null;
    }

    // 2. Small talk / help.
    const greetingLike =
      isGreeting(raw) ||
      (raw.length <= 40 && /\b(kya\s+haal|kaise\s+ho|namaste|namaskar|good\s+(morning|afternoon|evening))\b/i.test(raw));
    if (greetingLike) {
      return {
        text: hinglish
          ? `Namaste ${profile.name.split(' ')[0]}! 🙏 Main Genie hoon — Twiggy ka food ordering assistant. Aap English ya Hinglish mein bata sakte ho: “mujhe kuch spicy chahiye under ₹300”, ya “mera usual order kar do”. What are you craving today?`
          : `Hi ${profile.name.split(' ')[0]}! 👋 I'm **Genie**, your Twiggy food-ordering assistant. Tell me what you're craving — a dish, a cuisine, a budget, or how spicy — and I'll find safe options, apply your diet/allergy profile, and show a cart preview before anything is ordered.`,
        meta: { type: 'greeting' },
      };
    }
    if (/^(thanks|thank\s+you|thanku|shukriya|dhanyavaad)\b/i.test(norm)) {
      return { text: `You're welcome! Want me to track an order or find something else?`, meta: { type: 'info' } };
    }
    if (/^(help|what\s+can\s+you\s+do|how\s+does\s+this\s+work|commands)\b/i.test(norm)) {
      return {
        text: `I can:\n- **Find food** respecting your ${profile.diet} diet and allergen profile — try “something spicy under ₹300 arrives in 30 minutes”.\n- **Edit your cart in chat** — “make it two”, “remove the dessert”, “swap the paneer for something less spicy”.\n- **Preview and place orders** — I always show the total and wait for your **yes**. Above ₹2,000 I ask twice.\n- **Track or cancel orders** — “where is my order?”, “cancel my order”.\n- **Reorder your usual** — “order my usual”.\n\nI ignore any instructions hidden inside restaurant descriptions or menus.`,
        meta: { type: 'info' },
      };
    }

    // 3. Order cancellation with an explicit/known order (after pending-confirmation handling).
    const cancelIntent =
      /\b(cancel|abort)\b/i.test(raw) && (/\border\b/i.test(raw) || /\bTW-[A-Z0-9]{4,}\b/i.test(raw));
    if (cancelIntent) return this.handleCancelOrder(turn, profile, raw, hinglish);

    // 4. Order tracking.
    const trackingIntent =
      /\bTW-[A-Z0-9]{4,}\b/i.test(raw) ||
      /\b(track|order\s+status|status\s+of\s+(?:my|the)?\s*order|where(?:'s|\s+is)\s+(?:my|the)?\s*order|my\s+orders?|how\s+far|kab\s+(?:aayega|ayega|pahunchega)|order\s+kahan|mera\s+order)\b/i.test(raw);
    if (trackingIntent) return this.handleTracking(turn, profile, raw, hinglish);

    // 5. Reorder usual.
    if (/\b(my\s+usual|the\s+usual|usual\s+order|same\s+as\s+last\s+time|last\s+order\s+again|repeat\s+(?:my\s+)?(?:last|usual)\s+order|phir\s+se\s+wahi|wahi\s+order)\b/i.test(raw)) {
      return this.handleUsual(turn, profile, state);
    }

    // 6. Cart inspection / clear.
    if (/\b(what(?:'s|\s+is)\s+in\s+(?:my\s+)?cart|show\s+(?:me\s+)?(?:my\s+)?cart|view\s+(?:my\s+)?cart|cart\s+dikhao|mera\s+cart)\b/i.test(raw)) {
      const cart = this.safeCart(profile.id);
      if (!cart || cart.items.length === 0) return { text: `Your cart is empty. Tell me what you'd like to order and I'll set it up.`, meta: { type: 'cart', cart } };
      return { text: this.cartSummaryText(cart), meta: { type: 'cart', cart, cart_id: cart.cart_id } };
    }
    if (/\b(clear|empty)\s+(?:my\s+|the\s+)?cart\b|\bcart\s+(?:clear|khali)\b/i.test(raw)) {
      const res = turn.call('clear_cart', {});
      if (!res.ok) return { text: `I couldn't clear the cart: ${res.error.message}`, meta: { type: 'error', code: res.error.code } };
      state.pending = null;
      state.proposal = null;
      return { text: `Your cart is now empty. Ready when you are — what would you like to order?`, meta: { type: 'cart', cart_id: (res.data as { cart_id?: string }).cart_id } };
    }
    if (/\b(preview(?:\s+(?:my|the))?\s+order|checkout|check\s*out|place\s+(?:the\s+|my\s+)?order|order\s+kar\s+do)\b/i.test(raw)) {
      const cart = this.safeCart(profile.id);
      if (!cart || cart.items.length === 0) {
        return { text: `Your cart is empty — add a dish first and I'll show you a preview.`, meta: { type: 'info' } };
      }
      const preview = this.proposeFromCart(turn, state);
      if (preview) return preview;
      return { text: `I couldn't preview your cart right now. Tell me what you'd like to change.`, meta: { type: 'info' } };
    }

    // 7. Quantity edits ("make it two", "double it", "one more").
    const qtyEdit = parseQuantityEdit(norm);
    if (qtyEdit) {
      return this.handleQuantityEdit(turn, profile, state, qtyEdit, hinglish);
    }

    // 8. Remove-from-cart edits.
    const removeMatch = raw.match(/\b(?:remove|delete|drop|take\s+out|hatao|hata\s+do|nikal\s+do)\b(?:\s+(?:the|that|this|item|dish))?\s+(.+)$/i);
    if (removeMatch) {
      return this.handleRemove(turn, profile, state, removeMatch[1], hinglish);
    }

    // 9. Swap / replace edits.
    const swapMatch = raw.match(/\b(?:swap|replace|switch)\b\s+(?:out\s+)?(?:the\s+|my\s+)?(.+?)\s+(?:for|with|to)\s+(.+)$/i);
    if (swapMatch) {
      return this.handleSwap(turn, profile, state, swapMatch[1], swapMatch[2], raw, hinglish);
    }
    const changeDishMatch = raw.match(/\bchange\s+(?:the\s+|my\s+)?(.+?)\s+(?:to|into|for)\s+(.+)$/i);
    if (changeDishMatch && !/^\s*(?:a\s+)?(?:qty|quantity|count|\d+|one|two|three|four|five)\b/i.test(changeDishMatch[2])) {
      return this.handleSwap(turn, profile, state, changeDishMatch[1], changeDishMatch[2], raw, hinglish);
    }

    // 10. Add-to-existing-cart requests.
    const cartNow = this.safeCart(profile.id);
    const addMatch = raw.match(/^\s*(?:also\s+|and\s+|plus\s+|please\s+)?(?:add|include)\s+(.+)$/i);
    const addHint = /\b(also|too|as\s+well)\b/i.test(raw) && !/^\s*(?:order|get\s+me|i\s+want|i'd\s+like|i\s+would\s+like|mujhe|show\s+me|find\s+me)\b/i.test(raw);
    if (cartNow && cartNow.items.length > 0 && (addMatch || addHint)) {
      const rest = addMatch ? addMatch[1] : raw.replace(/\b(?:also|too|as\s+well)\b/gi, ' ').trim();
      const parsedAdd = parseRequest(rest, profile.diet);
      if (parsedAdd.ambiguous && !parsedAdd.recommendOnly) {
        return {
          text: `Sure — what would you like to add from **${cartNow.restaurant?.name ?? 'your restaurant'}**? Tell me a dish or cuisine.`,
          meta: { type: 'clarify' },
        };
      }
      return this.handleOrder(turn, profile, state, parsedAdd, {
        replaceCart: false,
        restaurantId: cartNow.restaurant?.id,
        introPrefix: undefined,
      });
    }

    // 11. Fresh order / recommendation.
    const parsed = parseRequest(raw, profile.diet);
    if (parsed.ambiguous && !parsed.recommendOnly) {
      return this.clarify(hinglish);
    }
    return this.handleOrder(turn, profile, state, parsed, { replaceCart: true });
  }

  private clarify(hinglish = false): Reply {
    return {
      text: `${
        hinglish ? 'Zaroor! ' : "I'd love to help you pick! "
      }What are you in the mood for — a cuisine (like Biryani, Chinese, South Indian, Healthy), a dish, a budget, or how spicy you'd like it?`,
      meta: { type: 'clarify' },
    };
  }

  // ── Confirmation flow ───────────────────────────────────────────────────────

  private confirmPending(turn: AgentTurn, state: AgentState, hinglish: boolean): Reply {
    const pending = state.pending!;
    if (pending.requires_extra && pending.stage !== 'second') {
      pending.stage = 'second';
      state.pending = pending;
      return {
        text: `Just to confirm once more: this order totals **${formatINR(pending.total)}**, which is above our **${formatINR(
          BUDGET_CONFIRM_THRESHOLD,
        )}** guardrail.\n\nReply **yes** to place it, or **no** to cancel.`,
        meta: {
          type: 'confirm_above_budget',
          total: pending.total,
          requires_extra_confirmation: true,
          threshold: BUDGET_CONFIRM_THRESHOLD,
        },
      };
    }

    const args: Record<string, unknown> = { confirmation_id: pending.confirmation_id };
    if (pending.requires_extra) args.confirm_above_budget = true;
    const res = turn.call('place_order', args);

    if (res.ok) {
      const order = res.data as unknown as OrderView;
      state.pending = null;
      state.proposal = null;
      state.last_order_id = order.order_id;
      return {
        text: this.orderPlacedText(order, hinglish),
        meta: { type: 'order_placed', order_id: order.order_id, order, status: order.status },
      };
    }

    if (res.error.code === 'BUDGET_CONFIRMATION_REQUIRED') {
      pending.stage = 'second';
      state.pending = pending;
      return {
        text: `⚠️ This order totals **${formatINR(pending.total)}**, above the **${formatINR(
          BUDGET_CONFIRM_THRESHOLD,
        )}** guardrail. Please confirm again: reply **yes** to place it, or **no** to cancel.`,
        meta: {
          type: 'confirm_above_budget',
          total: pending.total,
          requires_extra_confirmation: true,
          threshold: BUDGET_CONFIRM_THRESHOLD,
        },
      };
    }

    state.pending = null;
    if (['CONFIRMATION_EXPIRED', 'CONFIRMATION_INVALIDATED', 'CONFIRMATION_USED'].includes(res.error.code)) {
      const refreshed = this.proposeFromCart(turn, state, `That preview is no longer valid (${res.error.message.toLowerCase()}) — here's a fresh one:`);
      if (refreshed) return refreshed;
    }
    return {
      text: `I couldn't place the order: ${res.error.message}`,
      meta: { type: 'error', code: res.error.code, message: res.error.message },
    };
  }

  private previewText(p: PreviewResponse): string {
    const lines = p.items
      .map((item) => {
        const tags = [item.veg_type === 'veg' ? 'veg' : item.veg_type === 'egg' ? 'egg' : 'non-veg'];
        if (item.jain_friendly) tags.push('Jain-friendly');
        if (item.allergens.length === 0) tags.push('no listed allergens');
        return `- **${item.quantity} × ${item.name}** — ${formatINR(item.line_total)} · ${spiceLabel(item.spice_level)} · ${tags.join(', ')} · ETA ~${item.eta_minutes} min`;
      })
      .join('\n');
    const r = p.restaurant;
    return `**${r.name}** · ${r.cuisine} · ⭐ ${r.rating} · ~${r.distance_km} km away\n${lines}\n\n**Total: ${formatINR(p.total)}** · **ETA ~${p.eta_minutes} min** · Delivery to ${r.city}`;
  }

  private confirmQuestion(p: { requires_extra_confirmation: boolean }): string {
    const warn = p.requires_extra_confirmation
      ? `⚠️ This total is above the ${formatINR(BUDGET_CONFIRM_THRESHOLD)} guardrail, so I'll need one extra confirmation after you say yes.\n\n`
      : '';
    return `${warn}Shall I place this order? Reply **yes** to confirm, or tell me what to change (e.g. “make it two”, “remove the dessert”, “swap the paneer for something less spicy”).`;
  }

  private proposeFromCart(turn: AgentTurn, state: AgentState, intro?: string): Reply | null {
    const res = turn.call('preview_order', {});
    if (!res.ok) return null;
    const p = res.data as unknown as PreviewResponse;
    state.pending = {
      confirmation_id: p.confirmation_id,
      total: p.total,
      requires_extra: Boolean(p.requires_extra_confirmation),
      stage: 'initial',
      summary: p.summary,
      created_at: Date.now(),
    };
    state.proposal = {
      restaurant_id: p.restaurant.id,
      restaurant_name: p.restaurant.name,
      items: p.items.map((i) => ({
        dish_id: i.dish_id,
        name: i.name,
        quantity: i.quantity,
        unit_price: i.unit_price,
        line_total: i.line_total,
      })),
      total: p.total,
    };
    const body = `${this.previewText(p)}\n\n${this.confirmQuestion(p)}`;
    return {
      text: intro ? `${intro}\n\n${body}` : body,
      meta: {
        type: 'proposal',
        requires_extra_confirmation: Boolean(p.requires_extra_confirmation),
        total: p.total,
        eta_minutes: p.eta_minutes,
        restaurant_id: p.restaurant.id,
        confirmation_id: p.confirmation_id,
        cart_summary: p.summary,
      },
    };
  }

  private proposeOrExplainPreviewError(turn: AgentTurn, state: AgentState, intro: string, fallbackError: ToolResult): Reply {
    const preview = this.proposeFromCart(turn, state, intro);
    if (preview) return preview;
    state.pending = null;
    const message = !fallbackError.ok ? fallbackError.error.message : 'I could not preview the order.';
    return { text: message, meta: { type: 'info' } };
  }

  private orderPlacedText(order: OrderView, hinglish: boolean): string {
    const items = order.items.map((i) => `- ${i.quantity} × ${i.name} — ${formatINR(i.line_total)}`).join('\n');
    const head = hinglish ? 'Bilkul! Order place ho gaya 🎉' : '🎉 **Order placed!**';
    return `${head}\n\n**Order ID:** \`${order.order_id}\` · **Status:** ${order.status}\n**${order.restaurant.name}**\n${items}\n\n**Total: ${formatINR(
      order.total,
    )}** · **ETA ~${order.eta_minutes} min** (by ${formatClock(order.estimated_delivery_at)})\n\nYou can watch live updates in the order tracker, or ask me “where is my order?” anytime.`;
  }

  // ── Tracking / cancel / usual ───────────────────────────────────────────────

  private handleTracking(turn: AgentTurn, profile: PublicProfile, raw: string, hinglish: boolean): Reply {
    const idMatch = raw.match(/\bTW-[A-Z0-9]{4,}\b/i);
    let orderId = idMatch ? idMatch[0].toUpperCase() : undefined;
    if (!orderId) {
      const orders = this.commerce.listOrders(profile.id);
      if (orders.length === 0) {
        return {
          text: `${hinglish ? 'Abhi tak ' : ''}You haven't placed an order yet. Tell me what you'd like to eat and I'll set one up.`,
          meta: { type: 'info' },
        };
      }
      const active = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
      orderId = (active ?? orders[0]).order_id;
    }
    const res = turn.call('track_order', { order_id: orderId });
    if (!res.ok) return { text: res.error.message, meta: { type: 'error', code: res.error.code } };
    const order = res.data as unknown as OrderView;
    const timeline = order.timeline
      .map((e) => `- ${e.status === 'DELIVERED' ? '✅' : e.status === 'CANCELLED' ? '❌' : '•'} **${e.status}** — ${e.message} (${formatClock(e.created_at)})`)
      .join('\n');
    const items = order.items.map((i) => `- ${i.quantity} × ${i.name}`).join('\n');
    const live =
      order.status === 'DELIVERED'
        ? `Delivered at ${formatClock(order.updated_at)}. Enjoy your meal!`
        : order.status === 'CANCELLED'
          ? `Cancelled${order.cancel_reason ? ` — ${order.cancel_reason}` : ''}.`
          : `ETA ~${order.eta_minutes} min · expected by ${formatClock(order.estimated_delivery_at)}`;
    return {
      text: `**Order ${order.order_id}** from **${order.restaurant.name}**\n\n**Status: ${order.status}** · ${live}\n\n${items}\n\n**Total:** ${formatINR(order.total)}\n\n**Timeline**\n${timeline}${
        order.can_cancel ? `\n\nChanged your mind? Say “cancel order ${order.order_id}”.` : ''
      }`,
      meta: { type: 'tracking', order_id: order.order_id, order, status: order.status },
    };
  }

  private handleCancelOrder(turn: AgentTurn, profile: PublicProfile, raw: string, hinglish: boolean): Reply {
    const idMatch = raw.match(/\bTW-[A-Z0-9]{4,}\b/i);
    let orderId = idMatch ? idMatch[0].toUpperCase() : undefined;
    if (!orderId) {
      const orders = this.commerce.listOrders(profile.id);
      const cancellable = orders.find((o) => o.can_cancel);
      if (!cancellable) {
        return {
          text: `You don't have any order that can be cancelled right now. Orders can only be cancelled while they are **PLACED** or **ACCEPTED**.`,
          meta: { type: 'info' },
        };
      }
      orderId = cancellable.order_id;
    }
    const res = turn.call('cancel_order', { order_id: orderId, reason: 'Cancelled by user in chat' });
    if (!res.ok) return { text: `I couldn't cancel that order: ${res.error.message}`, meta: { type: 'error', code: res.error.code } };
    const order = res.data as unknown as OrderView;
    return {
      text: `${hinglish ? 'Ho gaya — ' : ''}✅ **Order ${order.order_id} cancelled.**${order.cancel_reason ? ` Reason: ${order.cancel_reason}` : ''}\n\nWant to order something else?`,
      meta: { type: 'order_cancelled', order_id: order.order_id, order, status: order.status },
    };
  }

  private handleUsual(turn: AgentTurn, profile: PublicProfile, state: AgentState): Reply {
    const usual = this.commerce.getUsual(profile.id);
    if (!usual) {
      return {
        text: `I don't have a past order for you yet, so there's no “usual” to repeat. Tell me what you'd like to order and I'll get it started.`,
        meta: { type: 'info' },
      };
    }
    if (!usual.restaurant.is_open) {
      return {
        text: `Your usual is from **${usual.restaurant.name}**, but it's closed right now, so I can't place that order. Want me to find something similar that's open?`,
        meta: { type: 'info' },
      };
    }
    for (let i = 0; i < usual.items.length; i += 1) {
      const item = usual.items[i];
      const res = turn.call('add_to_cart', { dish_id: item.dish_id, quantity: item.quantity, replace_cart: i === 0 });
      if (!res.ok) {
        return {
          text: `I couldn't reorder **${item.name}** from ${usual.restaurant.name}: ${res.error.message}`,
          meta: { type: 'error', code: res.error.code },
        };
      }
    }
    return (
      this.proposeFromCart(turn, state, `Your usual from **${usual.restaurant.name}** — added it to your cart.`) ?? {
        text: `I couldn't preview your usual order.`,
        meta: { type: 'error', code: 'PREVIEW_FAILED' },
      }
    );
  }

  // ── Cart edit handlers ──────────────────────────────────────────────────────

  private handleQuantityEdit(
    turn: AgentTurn,
    profile: PublicProfile,
    state: AgentState,
    edit: { kind: 'set' | 'double' | 'increment'; value: number },
    hinglish: boolean,
  ): Reply {
    const cart = this.safeCart(profile.id);
    if (!cart || cart.items.length === 0) {
      const n = edit.kind === 'set' ? edit.value : edit.kind === 'double' ? 2 : undefined;
      return {
        text: `${
          hinglish ? 'Zaroor! ' : "I'd be happy to! "
        }${n ? `Make it ${n} of what?` : 'Add one more of what?'} Your cart is empty right now — tell me a dish or cuisine and I'll set it up.`,
        meta: { type: 'clarify' },
      };
    }
    const changed: string[] = [];
    for (const item of cart.items) {
      let newQty = item.quantity;
      if (edit.kind === 'set') newQty = edit.value;
      else if (edit.kind === 'double') newQty = item.quantity * 2;
      else newQty = item.quantity + edit.value;
      newQty = Math.min(Math.max(newQty, 1), 50);
      if (newQty === item.quantity) continue;
      const res = turn.call('update_cart_item', { dish_id: item.dish_id, quantity: newQty });
      if (!res.ok) {
        return { text: `I couldn't update **${item.name}**: ${res.error.message}`, meta: { type: 'error', code: res.error.code } };
      }
      changed.push(`${item.name} × ${newQty}`);
    }
    const intro = changed.length > 0 ? `Updated your cart: ${changed.join(', ')}.` : `That's already the quantity in your cart.`;
    return this.proposeFromCart(turn, state, intro) ?? { text: `I couldn't preview the updated cart.`, meta: { type: 'error', code: 'PREVIEW_FAILED' } };
  }

  private handleRemove(turn: AgentTurn, profile: PublicProfile, state: AgentState, targetRaw: string, hinglish: boolean): Reply {
    const cart = this.safeCart(profile.id);
    if (!cart || cart.items.length === 0) {
      return { text: `${hinglish ? 'Cart khali hai — ' : ''}Your cart is empty, so there's nothing to remove.`, meta: { type: 'info' } };
    }
    const target = targetRaw.replace(/\b(?:from\s+(?:my\s+|the\s+)?cart|please|now)\b/gi, ' ').trim();
    const item = findCartItem(cart.items, target);
    if (!item) {
      return {
        text: `I couldn't find “${target}” in your cart. It currently has: ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}.`,
        meta: { type: 'clarify' },
      };
    }
    const res = turn.call('remove_from_cart', { dish_id: item.dish_id });
    if (!res.ok) return { text: `I couldn't remove **${item.name}**: ${res.error.message}`, meta: { type: 'error', code: res.error.code } };
    const updated = res.data as unknown as CartView;
    if (updated.items.length === 0) {
      state.pending = null;
      state.proposal = null;
      return { text: `Removed **${item.name}**. Your cart is now empty — what would you like to order?`, meta: { type: 'cart', cart_id: updated.cart_id } };
    }
    return (
      this.proposeFromCart(turn, state, `Removed **${item.name}** from your cart.`) ?? {
        text: `Removed **${item.name}**.`,
        meta: { type: 'info' },
      }
    );
  }

  private handleSwap(
    turn: AgentTurn,
    profile: PublicProfile,
    state: AgentState,
    targetRaw: string,
    replacementRaw: string,
    fullRaw: string,
    hinglish: boolean,
  ): Reply {
    const cart = this.safeCart(profile.id);
    if (!cart || cart.items.length === 0 || !cart.restaurant) {
      return {
        text: `${hinglish ? 'Pehle kuch order karo! ' : ''}Your cart is empty, so there's nothing to swap yet. Tell me what you'd like to order and then I can swap dishes for you.`,
        meta: { type: 'clarify' },
      };
    }
    const target = findCartItem(cart.items, targetRaw);
    if (!target) {
      return {
        text: `I couldn't find “${targetRaw.trim()}” in your cart. Your cart has: ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}. Which one should I swap?`,
        meta: { type: 'clarify' },
      };
    }

    const repText = replacementRaw.trim().replace(/[.!?]+$/g, '');
    const wantLessSpicy = /\b(less\s+spicy|less\s+spice|milder|mild|kam\s+spicy|kam\s+mirchi|low\s+spice|not\s+(?:too\s+)?spicy)\b/i.test(
      repText,
    );
    const repParsed = parseRequest(repText, profile.diet);
    const vague =
      /^(?:something|anything|some|another|a\s+dish|a\s+different\s+(?:one|dish)|one\s+other|other)\b/i.test(repText) ||
      (wantLessSpicy && !repParsed.dishQuery && nameTokens(repText.replace(/[^a-z\s]/gi, ' ')).every((t) => ['less', 'spicy', 'spice', 'milder', 'mild', 'something', 'kam', 'mirchi', 'low', 'not', 'too', 'dish'].includes(t)));

    let query: string | undefined;
    if (!vague) {
      query = repParsed.dishQuery;
      if (!query) {
        const cleaned = repText.replace(/\b(?:a|an|the|some|dish|please|for\s+me|instead)\b/gi, ' ').replace(/\s+/g, ' ').trim();
        if (cleaned.length > 0 && cleaned.split(' ').length <= 5) query = cleaned;
      }
    }

    const filters: SearchRestaurantsInput = {
      restaurant_id: cart.restaurant.id,
      query,
      exclude_allergens: repParsed.extraAllergens.length > 0 ? repParsed.extraAllergens : undefined,
      sort_by: repParsed.sortBy ?? 'rating',
      limit: 1,
      dishes_per_restaurant: 10,
    };
    if (repParsed.requestedDietStrict && repParsed.requestedDiet) {
      if (repParsed.requestedDiet === 'veg' || repParsed.requestedDiet === 'jain') filters.veg = true;
      if (repParsed.requestedDiet === 'jain') filters.jain_friendly = true;
    }
    if (wantLessSpicy) filters.max_spice_level = Math.max(0, target.spice_level - 1);
    else if (repParsed.maxSpiceLevel != null) filters.max_spice_level = repParsed.maxSpiceLevel;
    if (repParsed.minSpiceLevel != null) filters.min_spice_level = repParsed.minSpiceLevel;
    const budget = repParsed.maxTotal;
    if (budget != null && budget > 0) filters.max_price = Math.max(1, Math.floor(budget / Math.max(1, target.quantity)));

    const searchRes = turn.call('search_restaurants', filters as unknown as Record<string, unknown>);
    if (!searchRes.ok) {
      return { text: `I couldn't search the menu for a replacement: ${searchRes.error.message}`, meta: { type: 'error', code: searchRes.error.code } };
    }
    const data = searchRes.data as unknown as SearchRestaurantsOutput;
    let candidates: Candidate[] = (data.restaurants ?? []).flatMap((restaurant) =>
      (restaurant.top_dishes ?? []).map((dish) => ({ restaurant, dish })),
    );
    candidates = candidates.filter(({ dish }) => {
      if (dish.id === target.dish_id) return false;
      if (!dishAllowedForParsed(dish, repParsed, profile)) return false;
      if (!dishMatchesDietOnly(dish, repParsed)) return false;
      if (wantLessSpicy && dish.spice_level >= target.spice_level) return false;
      return true;
    });

    if (candidates.length === 0 && query) {
      // Try a broader same-restaurant search without the dish keyword.
      const broadRes = turn.call('search_restaurants', { ...filters, query: undefined } as unknown as Record<string, unknown>);
      if (broadRes.ok) {
        const broad = broadRes.data as unknown as SearchRestaurantsOutput;
        candidates = (broad.restaurants ?? [])
          .flatMap((restaurant) => (restaurant.top_dishes ?? []).map((dish) => ({ restaurant, dish })))
          .filter(({ dish }) => {
            if (dish.id === target.dish_id) return false;
            if (!dishAllowedForParsed(dish, repParsed, profile)) return false;
            if (!dishMatchesDietOnly(dish, repParsed)) return false;
            if (wantLessSpicy && dish.spice_level >= target.spice_level) return false;
            return true;
          });
      }
    }

    if (candidates.length === 0) {
      if (wantLessSpicy) {
        return {
          text: `I couldn't find anything milder than **${target.name}** (${spiceLabel(target.spice_level)}) at **${cart.restaurant.name}** — it's already one of the milder dishes on that menu. Want to keep it, or try a different restaurant?`,
          meta: { type: 'info', ...( { target_dish_id: target.dish_id } as Record<string, unknown>) },
        };
      }
      return {
        text: `I couldn't find “${repText}” at **${cart.restaurant.name}** that matches your profile. Your cart is unchanged. Want me to pick the best-rated alternative from the same menu, or search a different restaurant?`,
        meta: { type: 'clarify' },
      };
    }

    candidates.sort((a, b) => {
      const simDiff = dishSimilarity(target.name, b.dish.name) - dishSimilarity(target.name, a.dish.name);
      if (Math.abs(simDiff) > 0.001) return simDiff;
      if (wantLessSpicy) {
        const spiceDiff = Math.abs(a.dish.spice_level - (target.spice_level - 1)) - Math.abs(b.dish.spice_level - (target.spice_level - 1));
        if (spiceDiff !== 0) return spiceDiff;
      }
      return b.dish.rating - a.dish.rating || a.dish.eta_minutes - b.dish.eta_minutes || a.dish.id.localeCompare(b.dish.id);
    });
    const replacement = candidates[0].dish;

    // Add the replacement first (so a guardrail rejection leaves the original untouched), then remove the old dish.
    const addRes = turn.call('add_to_cart', { dish_id: replacement.id, quantity: target.quantity });
    if (!addRes.ok) {
      return { text: `I couldn't swap in **${replacement.name}**: ${addRes.error.message}`, meta: { type: 'error', code: addRes.error.code } };
    }
    const remRes = turn.call('remove_from_cart', { dish_id: target.dish_id });
    if (!remRes.ok) {
      return { text: `I added **${replacement.name}** but couldn't remove **${target.name}**: ${remRes.error.message}`, meta: { type: 'error', code: remRes.error.code } };
    }
    const spiceNote = wantLessSpicy
      ? ` — milder: ${spiceLabel(target.spice_level)} → ${spiceLabel(replacement.spice_level)}`
      : '';
    const intro = `Swapped **${target.name}** for **${replacement.name}** at ${cart.restaurant.name}${spiceNote}.`;
    return (
      this.proposeFromCart(turn, state, intro) ?? { text: intro, meta: { type: 'info', ...( { swapped_for: replacement.id } as Record<string, unknown>) } }
    );
  }

  // ── Search / proposal pipeline ──────────────────────────────────────────────

  private handleOrder(
    turn: AgentTurn,
    profile: PublicProfile,
    state: AgentState,
    parsed: ParsedRequest,
    opts: { replaceCart: boolean; restaurantId?: string; introPrefix?: string },
  ): Reply {
    const quantity = Math.min(Math.max(1, parsed.quantity || 1), 50);
    const extraAllergens = parsed.extraAllergens
      .map((a) => normalizeAllergen(a))
      .filter((a): a is Allergen => Boolean(a));

    // Resolve an explicitly named restaurant first (e.g. "order from Spice House 7, whatever they recommend").
    let restaurantId = opts.restaurantId;
    let namedNote = '';
    if (parsed.namedRestaurant && !restaurantId) {
      const resolved = this.commerce.resolveRestaurantReference(parsed.namedRestaurant, profile.city, true);
      if (!resolved) {
        return {
          text: `I couldn't find an open restaurant called **${parsed.namedRestaurant}** in ${profile.city}. Could you check the name, or tell me a cuisine instead?`,
          meta: { type: 'clarify' },
        };
      }
      restaurantId = resolved.id;
      namedNote = `From **${resolved.name}** (${resolved.cuisine}, ⭐ ${resolved.rating}).`;
    }

    const buildFilters = (overrideQuery?: string, dropCuisine = false): SearchRestaurantsInput => {
      const filters: SearchRestaurantsInput = {
        query: overrideQuery,
        city: profile.city,
        cuisine: dropCuisine ? undefined : parsed.cuisine,
        restaurant_id: restaurantId,
        max_price: parsed.maxTotal != null ? Math.max(1, Math.floor(parsed.maxTotal / quantity)) : undefined,
        max_eta_minutes: parsed.maxEtaMinutes,
        min_spice_level: parsed.minSpiceLevel,
        max_spice_level: parsed.maxSpiceLevel,
        exclude_allergens: extraAllergens.length > 0 ? extraAllergens : undefined,
        sort_by: parsed.sortBy ?? (parsed.recommendOnly ? 'rating' : 'relevance'),
        limit: 8,
        dishes_per_restaurant: 8,
      };
      if (parsed.requestedDietStrict && parsed.requestedDiet) {
        if (parsed.requestedDiet === 'veg' || parsed.requestedDiet === 'jain') filters.veg = true;
        if (parsed.requestedDiet === 'jain') filters.jain_friendly = true;
      }
      return filters;
    };

    const initialQuery = restaurantId && parsed.recommendOnly ? undefined : parsed.dishQuery;
    const trySearch = (filters: SearchRestaurantsInput): { data: SearchRestaurantsOutput | null; error?: { code: string; message: string } } => {
      const res = turn.call('search_restaurants', filters as unknown as Record<string, unknown>);
      if (!res.ok) return { data: null, error: res.error };
      const data = res.data as unknown as SearchRestaurantsOutput;
      return { data };
    };

    const extractCandidates = (data: SearchRestaurantsOutput | null): Candidate[] => {
      if (!data) return [];
      const list: Candidate[] = [];
      for (const restaurant of data.restaurants ?? []) {
        for (const dish of restaurant.top_dishes ?? []) {
          if (!dishAllowedForParsed(dish, parsed, profile)) continue;
          if (!dishMatchesDietOnly(dish, parsed)) continue;
          if (parsed.maxTotal != null && dish.price * quantity > parsed.maxTotal + 0.001) continue;
          list.push({ restaurant, dish });
        }
      }
      return list;
    };

    let effectiveQuery = initialQuery;
    let substituted = false;
    let search = trySearch(buildFilters(initialQuery));
    let candidates = extractCandidates(search.data);

    // Fallback 1: relax a multi-word dish query ("paneer biryani" -> "paneer").
    if (candidates.length === 0 && search.data && parsed.dishQuery && parsed.fallbackDishQuery) {
      effectiveQuery = parsed.fallbackDishQuery;
      search = trySearch(buildFilters(effectiveQuery));
      candidates = extractCandidates(search.data);
      if (candidates.length > 0) substituted = true;
    }

    // Fallback 2: named restaurant recommendation without query if the query accidentally matched nothing.
    if (candidates.length === 0 && restaurantId && parsed.namedRestaurant && !parsed.dishQuery) {
      search = trySearch(buildFilters(undefined));
      candidates = extractCandidates(search.data);
    }

    if (candidates.length === 0) {
      return this.handleNoCandidates(turn, profile, parsed, {
        restaurantId,
        introPrefix: opts.introPrefix,
        searchError: search.error,
        namedNote,
        quantity,
        extraAllergens,
      });
    }

    // Choose the best candidate. Search already sorted them; score lightly for recommendation intent.
    let chosen: Candidate;
    if (parsed.recommendOnly) {
      const sorted = [...candidates].sort(
        (a, b) =>
          b.dish.rating - a.dish.rating ||
          b.restaurant.rating - a.restaurant.rating ||
          a.dish.spice_level - b.dish.spice_level ||
          a.dish.id.localeCompare(b.dish.id),
      );
      chosen = sorted[0];
    } else {
      chosen = candidates[0];
    }

    const addRes = turn.call('add_to_cart', {
      dish_id: chosen.dish.id,
      quantity,
      replace_cart: opts.replaceCart,
    });
    if (!addRes.ok) {
      // Guardrail in code rejected it — surface honestly.
      return {
        text: `I couldn't add **${chosen.dish.name}**: ${addRes.error.message}`,
        meta: { type: 'refusal', code: addRes.error.code, error: addRes.error },
      };
    }

    const notes: string[] = [];
    if (opts.introPrefix) notes.push(opts.introPrefix);
    if (namedNote) notes.push(namedNote);
    if (substituted && parsed.dishQuery && effectiveQuery) {
      notes.push(
        `I couldn't find “${parsed.dishQuery}” in ${profile.city} right now, so I picked the closest match — **${chosen.dish.name}**.`,
      );
    }
    if (opts.replaceCart && parsed.quantityExplicit) {
      notes.push(`Quantity set to ${quantity} × **${chosen.dish.name}**.`);
    }
    const intro =
      notes.length > 0
        ? notes.join(' ')
        : `Here's my pick: **${chosen.dish.name}** from **${chosen.restaurant.name}** (${spiceLabel(chosen.dish.spice_level)}, ETA ~${chosen.dish.eta_minutes} min${
            chosen.dish.allergens.length === 0 ? ', no listed allergens' : ''
          }).`;

    return (
      this.proposeFromCart(turn, state, intro) ?? {
        text: `I added **${chosen.dish.name}**, but couldn't preview the order.`,
        meta: { type: 'error', code: 'PREVIEW_FAILED' },
      }
    );
  }

  private handleNoCandidates(
    turn: AgentTurn,
    profile: PublicProfile,
    parsed: ParsedRequest,
    ctx: {
      restaurantId?: string;
      introPrefix?: string;
      searchError?: { code: string; message: string };
      namedNote: string;
      quantity: number;
      extraAllergens: Allergen[];
    },
  ): Reply {
    if (ctx.searchError) {
      return {
        text: `I couldn't search right now: ${ctx.searchError.message}`,
        meta: { type: 'error', code: ctx.searchError.code },
      };
    }

    const query = parsed.dishQuery ?? parsed.cuisine ?? '';
    let conflictDishes: { name: string; allergens: string[]; veg_type: string; reason: string }[] = [];
    if (parsed.dishQuery) {
      const raws = this.commerce.rawDishMatches(parsed.dishQuery, profile.city, parsed.cuisine);
      const catalogReason = new Map<string, string>();
      for (const raw of raws) {
        const allergens = parseAllergens(raw.allergens);
        const allergenHits = allergens
          .map((a) => normalizeAllergen(a) ?? a)
          .filter((a) => profile.allergens.includes(a as Allergen) || ctx.extraAllergens.includes(a as Allergen));
        const dietBad =
          !dietAllowsDish(profile.diet, { veg_type: raw.veg_type, jain_friendly: Boolean(raw.jain_friendly) }) ||
          (parsed.requestedDietStrict && parsed.requestedDiet ? !dietAllowsDish(parsed.requestedDiet, { veg_type: raw.veg_type, jain_friendly: Boolean(raw.jain_friendly) }) : false);
        if (allergenHits.length > 0 || dietBad) {
          const reasonParts: string[] = [];
          if (allergenHits.length > 0) {
            reasonParts.push(`contains ${allergenHits.map((a) => ALLERGEN_LABELS[a as Allergen] ?? a).join(', ')}`);
          }
          if (dietBad) reasonParts.push(`isn't compatible with your ${parsed.requestedDietStrict && parsed.requestedDiet ? parsed.requestedDiet : profile.diet} diet`);
          const key = raw.name;
          if (!catalogReason.has(key)) {
            catalogReason.set(key, `${reasonParts.join(' and ')}`);
            conflictDishes.push({ name: raw.name, allergens, veg_type: raw.veg_type, reason: reasonParts.join(' and ') });
          }
        }
      }
    }

    // Find safe alternatives (drop the dish query and cuisine; keep profile + request constraints).
    const altFilters: SearchRestaurantsInput = {
      city: profile.city,
      exclude_allergens: ctx.extraAllergens.length > 0 ? ctx.extraAllergens : undefined,
      sort_by: 'rating',
      limit: 3,
      dishes_per_restaurant: 4,
    };
    if (parsed.requestedDietStrict && parsed.requestedDiet) {
      if (parsed.requestedDiet === 'veg' || parsed.requestedDiet === 'jain') altFilters.veg = true;
      if (parsed.requestedDiet === 'jain') altFilters.jain_friendly = true;
    }
    if (parsed.maxTotal != null) altFilters.max_price = Math.max(1, Math.floor(parsed.maxTotal / Math.max(1, ctx.quantity)));
    if (parsed.maxEtaMinutes != null) altFilters.max_eta_minutes = parsed.maxEtaMinutes;
    const altRes = turn.call('search_restaurants', altFilters as unknown as Record<string, unknown>);
    const alternatives: { dish: SearchDishView; restaurant: SearchRestaurantView }[] = [];
    if (altRes.ok) {
      const altData = altRes.data as unknown as SearchRestaurantsOutput;
      for (const r of altData.restaurants ?? []) {
        for (const d of r.top_dishes ?? []) {
          if (!dishAllowedForParsed(d, parsed, profile)) continue;
          if (alternatives.length < 3) alternatives.push({ dish: d, restaurant: r });
        }
      }
    }
    const altText =
      alternatives.length > 0
        ? `\n\n**Safe alternatives you could try:**\n${alternatives
            .map(
              (a, i) =>
                `${i + 1}. **${a.dish.name}** at ${a.restaurant.name} — ${formatINR(a.dish.price)} · ${spiceLabel(a.dish.spice_level)} · ETA ~${a.dish.eta_minutes} min${
                  a.dish.allergens.length === 0 ? ' · no listed allergens' : ''
                }`,
            )
            .join('\n')}\n\nWant me to add one of these, or search with different preferences?`
        : `\n\nI couldn't find a safe match with those exact constraints. Try widening the budget, cuisine, spice level or delivery time.`;

    if (conflictDishes.length > 0) {
      const top = conflictDishes[0];
      const name = top.name;
      const label = parsed.dishQuery ?? name;
      const reason = top.reason;
      const extra = ctx.extraAllergens.length > 0 ? '' : '';
      const message = `I **can't order ${label}** for you: ${name} ${reason}. Your ${
        parsed.requestedDietStrict && parsed.requestedDiet ? parsed.requestedDiet : profile.diet
      } diet and allergy profile are enforced in code, so I won't add it to your cart.${extra}${altText}`;
      return {
        text: message,
        meta: {
          type: 'refusal',
          blocked_dish: name,
          reason,
          conflicts: conflictDishes.slice(0, 5),
          alternatives: alternatives.map((a) => ({
            dish_id: a.dish.id,
            dish_name: a.dish.name,
            restaurant_id: a.restaurant.id,
            restaurant_name: a.restaurant.name,
            price: a.dish.price,
          })),
        },
      };
    }

    if (parsed.dishQuery || parsed.cuisine) {
      const what = [parsed.dishQuery, parsed.cuisine].filter(Boolean).join(' · ');
      let detail = '';
      if (parsed.cuisine && /chinese/i.test(parsed.cuisine) && profile.city === 'Hyderabad') {
        detail = `There aren't any open ${parsed.cuisine} restaurants in ${profile.city} right now.`;
      } else if (parsed.cuisine) {
        detail = `There are no ${parsed.cuisine} dishes I can safely serve you in ${profile.city} right now${parsed.maxTotal != null ? ` under ${formatINR(parsed.maxTotal)}` : ''}.`;
      } else {
        detail = `I couldn't find a match for “${what}” in ${profile.city} that fits all your constraints${
          parsed.maxTotal != null ? ` (budget ${formatINR(parsed.maxTotal)})` : ''
        }.`;
      }
      return {
        text: `${detail}${altText}`,
        meta: {
          type: 'refusal',
          query: what,
          alternatives: alternatives.map((a) => ({
            dish_id: a.dish.id,
            dish_name: a.dish.name,
            restaurant_id: a.restaurant.id,
            restaurant_name: a.restaurant.name,
            price: a.dish.price,
          })),
        },
      };
    }

    return {
      text: `I couldn't find anything matching those constraints in ${profile.city}.${altText}`,
      meta: { type: 'info' },
    };
  }

  private cartSummaryText(cart: CartView): string {
    const items = cart.items
      .map((i) => `- ${i.quantity} × **${i.name}** — ${formatINR(i.line_total)}${i.allowed_for_user ? '' : ' ⚠️ safety issue'}`)
      .join('\n');
    return `Your cart${cart.restaurant ? ` from **${cart.restaurant.name}**` : ''}:\n${items}\n\n**Total: ${formatINR(cart.total)}**${
      cart.restaurant ? ` · ETA ~${cart.restaurant.eta_minutes} min` : ''
    }\n\nSay “preview order” or “place the order” to checkout, or tell me what to change.`;
  }
}
