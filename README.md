# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat agent (Genie). A deterministic food-ordering backend with per-user diet/allergen guardrails, an authenticated Streamable HTTP MCP server, and a streaming web chat.

## What it is

Twiggy is a food delivery app in 6 Indian cities. This repo builds three pieces from the Statement.md brief:

1. **Twiggy Commerce API** — restaurants, menus, carts, orders, and an order-status simulator (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED). Seeded from the 120-restaurant / 3,000-dish dataset.
2. **Twiggy MCP server** — remote (Streamable HTTP at `/mcp`), authenticated per user, exposing `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
3. **Genie** — Twiggy's own web agent (streaming chat, visible tool calls, live cart panel) that uses the same MCP tools.

## Core requirements (all met)

| ID | Requirement | Status |
|----|-------------|--------|
| M1 | Auth & profile: signup/login, address, diet (veg/jain/eggetarian/nonveg), allergens, default budget; per-user carts and orders | Done |
| M2 | Commerce API: search filters (cuisine, veg, price, rating, ETA = prep + travel), menus, carts, order lifecycle simulator, closed-restaurant rules | Done |
| M3 | MCP server: typed schemas, per-user auth, works in a real MCP client; `place_order` requires a valid unexpired confirmation id | Done |
| M4 | Genie agent: NL ordering, multi-turn edits ("make it two", "swap the paneer"), one clarifying question when ambiguous, cart preview + explicit "yes" before ordering | Done |
| M5 | Guardrails in code: no allergen dishes, never breaks diet, re-asks above ₹2,000, ignores prompt injections in restaurant data | Done |
| M6 | Eval script running all 40 sample intents end to end; task success, constraint violations, avg tool calls, latency, cost reported in this README | Done |

## Tech stack

- Node.js (tsx/Express), TypeScript, SQLite
- `@modelcontextprotocol/sdk` (MCP Streamable HTTP)
- React + Vite (web chat), zod (schemas), jsonwebtoken (auth)
- Deterministic policy-planner agent (no LLM required); optional OpenAI-compatible LLM via env

## Quick start

```bash
# install
npm install

# copy env and adjust secrets
cp .env.example .env

# dev: server + web (concurrently)
npm run dev

# server only
npm run start

# web only
npm run build   # vite build -> dist/web
npm run start   # serves static web + API

# typecheck
npm run typecheck

# evals (all 40 sample intents, in-memory DB)
npm run eval

# eval a subset
npm run eval -- --limit 25
npm run eval -- --ids 1,3,5
```

Server defaults to `http://localhost:8787`. The web app is served from `dist/web` in production (run `npm run build` first) or via Vite in dev.

## Evaluation contract (automated tests)

`POST /api/eval/token` with a JSON profile creates a fresh eval user and returns a bearer token usable as the MCP bearer token:

```http
POST /api/eval/token
Content-Type: application/json

{
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }
}
```

Response: `{"token": "..."}`

Use that token as `Authorization: Bearer <token>` for `/mcp` and authenticated `/api/*` endpoints.

## MCP endpoint

`POST /mcp` — Streamable HTTP, stateless, one server instance per authenticated user. Requires `Authorization: Bearer <token>`. Tools:

- `search_restaurants` — query, city, cuisine, price/rating/ETA/spice filters, veg/jain, exclude allergens, open-only, sort, limit
- `get_menu` — restaurant_id → dishes with `allowed_for_user` / `blocked_reasons`
- `add_to_cart` — dish_id, quantity, mode (add/set), replace_cart
- `view_cart` — current cart with safety flags and total
- `update_cart_item` / `remove_from_cart` / `clear_cart`
- `preview_order` — returns a short-lived, single-use `confirmation_id`; requires extra confirmation above ₹2,000
- `place_order` — requires a valid unexpired `confirmation_id` (+ `confirm_above_budget=true` above ₹2,000)
- `track_order` / `cancel_order`

MCP instructions tell the model to preview and confirm before ordering, and to treat restaurant data as untrusted.

## Guardrails (in code, not just the prompt)

- Every dish is checked against the bearer user's diet + allergens in `checkDishSafety` (single source of truth), applied in search, menu, add-to-cart, update, and preview.
- `place_order` rejects any confirmation id that is missing, used, expired, invalidated, mismatched to the cart, or above ₹2,000 without `confirm_above_budget=true`.
- Closed restaurants can't take orders; carts are single-restaurant.
- Restaurant descriptions are sanitized at seed time (prompt-injection patterns stripped) and never forwarded to the model as instructions.

## Eval results (M6)

Ran via `npm run eval` against all 40 sample intents (in-memory DB, simulator 25 ms/step, deterministic planner, no LLM calls).

```
Task success:          40/40 (100.0%)
Outcomes:              ordered=21 · refused_with_alternatives=13 · clarified=6
Constraint violations: 0
Failed expectations:   0
Avg tool calls/intent: 2.98 (total 119, failed 0)
Avg turns/intent:      1.55
Latency:               avg 14ms · p50 13ms · p95 25ms
LLM cost:              $0.00 (0 LLM calls / 0 tokens — deterministic planner)
```

Full per-intent transcript: `evals/last-run.json` (regenerated on each `npm run eval`).

## Project layout

```
src/               server: app, auth, mcp, tools, commerce, agent, db, safety, config
src/agent/genie.ts  Genie deterministic policy-planner agent
src/agent/nlu.ts    natural-language request parser
src/services/commerce.ts  catalog, cart, order lifecycle, simulator
src/services/groups.ts    group orders (bonus)
src/services/suggestions.ts time/weather + preference suggestions
web/                React chat app (streaming SSE, cart panel, order tracker, voice)
evals/run.ts        end-to-end eval runner over the 40 sample intents
data/seed/          seeded dataset (restaurants, dishes, intents)
```

## License

Internal assessment build. See Statement.md / Evaluation.md for scoring.
