# Architecture — Twiggy Genie

## Overview

Three pieces share one commerce backend:

1. **Twiggy Commerce API** (`src/services/commerce.ts`) — catalog, carts, order lifecycle simulator.
2. **Twiggy MCP server** (`src/mcp.ts`) — Streamable HTTP at `/mcp`, one server instance per authenticated user.
3. **Genie web agent** (`src/agent/genie.ts`) — streaming chat over the same tools.

All are wired together in `src/app.ts` (Express) with SQLite persistence (`src/db.ts`).

## Components

### CommerceService
- `searchRestaurants` — city/cuisine/price/rating/ETA/spice/veg/jain/allergen filters; ETA = prep_minutes + haversine travel time to the user's address.
- `getMenu` — per-dish `allowed_for_user` / `blocked_reasons` from the user's diet + allergen profile.
- Cart — single-restaurant, active per user; add/update/remove/clear. Any cart change invalidates pending confirmations.
- `previewOrder` — validates cart (non-empty, open, safe), snapshots cart + total, issues a short-lived single-use `confirmation_id` bound to the user and exact cart snapshot (SHA-256 fingerprint). Above ₹2,000 sets `requires_extra_confirmation`.
- `placeOrder` — requires valid unexpired unused `confirmation_id`; re-validates cart snapshot fingerprint and total inside a transaction; single-use enforced under concurrency; `confirm_above_budget=true` required above ₹2,000.
- Order lifecycle simulator — `advanceDueOrders` advances PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED on a tick; emits `order` events for SSE live tracking.
- `trackOrder` / `cancelOrder` / `listOrders` / `getUsual` (preference memory).

### ToolService + MCP server
- Eight tools with zod input/output schemas (`src/tools.ts`), registered on an `McpServer` per user (`src/mcp.ts`).
- `/mcp` resolves the bearer token to a user, builds a fresh MCP server, and handles the Streamable HTTP request. Stateless — no cross-user session leakage.
- Same `ToolService` backs both MCP and the REST `/api/*` commerce routes, so guardrails are identical everywhere.

### Genie agent (deterministic policy planner)
- NLU parser (`src/agent/nlu.ts`) extracts dish query, cuisine, budget, spice, quantity, diet strictness, named restaurant.
- Dispatcher handles: pending confirmations (yes/no), greetings/help, cancel, track, reorder-usual, cart inspect/clear, quantity edits, remove, swap, add-to-cart, fresh order.
- Always previews (`preview_order`) and asks "Shall I place this order?" before `place_order`; asks again above ₹2,000 (`confirm_above_budget`); asks one clarifying question when ambiguous.
- Multi-turn edits ("make it two", "swap the paneer for something less spicy") mutate the cart then re-preview.
- Streaming SSE (`/api/chat`) with tool-call trace events and text deltas.

### Guardrails (M5)
- `checkDishSafety` (`src/safety.ts`) is the single source of truth: allergen conflicts + diet conflict (veg/jain/eggetarian/nonveg). Applied in search, menu, add-to-cart, update, preview, and place.
- Restaurant descriptions are sanitized at seed time (prompt-injection sentence patterns stripped) and never forwarded to the model.
- `place_order` rejects missing/used/expired/invalidated/mismatched confirmation ids and over-budget orders without re-confirmation.

## Why the confirmation id lives in code

`preview_order` is the only source of a valid `confirmation_id`. It is server-generated (`crypto.randomBytes`), stored in the `confirmations` table, bound to `user_id` + `cart_id` + a `snapshot_hash` of the exact cart, with an expiry and single-use flag. `place_order` re-fetches the row inside a transaction and verifies `used_at`, `invalidated_at`, `expires_at`, `cart_id`, `restaurant_id`, `snapshot_hash`, and total. The model cannot invent or replay a confirmation id, so an order can never be placed without a fresh preview — and the user always sees the cart preview and says "yes" first.

## Data flow

```
User message (/api/chat, SSE)
  → Genie agent (NLU + policy planner)
    → ToolService (commerce + guardrails)
      → SQLite (users, profiles, restaurants, dishes, carts, confirmations, orders, events)
  → streamed text + tool-call trace + cart to client

MCP client → POST /mcp (Bearer token)
  → buildMcpServer(userId) → ToolService → SQLite
```

## Simulator

`SIMULATOR_STEP_MS` (default 2000 ms) drives lifecycle transitions. Orders reach DELIVERED after `eta_minutes` plus simulator steps. SSE `/api/orders/:id/events` pushes live `order_update` events.

## Deployment

- `npm run build` (Vite) → `dist/web`, served statically by Express.
- `npm run start` (`tsx src/server.ts`).
- Set `JWT_SECRET`, `DATABASE_PATH`, `PORT`, `SIMULATOR_STEP_MS`, `CONFIRMATION_TTL_MS` via `.env`.
