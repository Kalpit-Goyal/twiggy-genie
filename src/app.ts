import fs from 'node:fs';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { GenieAgent } from './agent/genie';
import { authenticate, createUser, getPublicProfile, signToken, updateProfile, verifyToken } from './auth';
import { loadConfig, type AppConfig } from './config';
import {
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
} from './conversations';
import { openDatabase, seedDataset, type Db } from './db';
import { AppError, ERROR_STATUS } from './errors';
import { buildMcpServer } from './mcp';
import { ensureDemoUser } from './seedDemo';
import { CommerceService } from './services/commerce';
import { GroupService } from './services/groups';
import { getSuggestions } from './services/suggestions';
import { ToolService, type ToolResult } from './tools';

export interface AppOverrides extends Partial<AppConfig> {
  db?: Db;
  startSimulator?: boolean;
}

export interface AppContext {
  app: express.Express;
  config: AppConfig;
  db: Db;
  commerce: CommerceService;
  tools: ToolService;
  agent: GenieAgent;
  close: () => void;
}

function chunkText(text: string, target = 22): string[] {
  const parts = text.split(/(\s+)/).filter((p) => p.length > 0);
  const chunks: string[] = [];
  let current = '';
  for (const part of parts) {
    current += part;
    if (current.length >= target && /\s$/.test(current)) {
      chunks.push(current);
      current = '';
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapToolErrorStatus(code: string): number {
  return ERROR_STATUS[code] ?? (code === 'INTERNAL_ERROR' ? 500 : 400);
}

function sendToolResult(res: Response, result: ToolResult): void {
  if (result.ok) {
    res.status(200).json({ ok: true, ...result.data });
  } else {
    res.status(mapToolErrorStatus(result.error.code)).json({ ok: false, error: result.error });
  }
}

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && /^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return null;
}

function parseBool(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  const s = String(value).toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return undefined;
}

function parseNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function createApp(overrides: AppOverrides = {}): AppContext {
  const config = loadConfig(overrides);
  const db = overrides.db ?? openDatabase(config.databasePath);
  seedDataset(db, config.seedDir);
  if (config.seedDemo) ensureDemoUser(db);

  const commerce = new CommerceService(db, {
    simulatorStepMs: config.simulatorStepMs,
    confirmationTtlMs: config.confirmationTtlMs,
  });
  const tools = new ToolService(commerce);
  const groups = new GroupService(db, commerce);
  const agent = new GenieAgent(tools, commerce, db);

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    if (req.path.startsWith('/api/') || req.path === '/mcp') res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(
    cors({
      origin: true,
      credentials: false,
      allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'Mcp-Session-Id', 'MCP-Protocol-Version', 'Last-Event-ID', 'X-Group-Guest'],
      exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'],
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  const resolveUser = (req: Request, allowQueryToken = false): string | null => {
    let token = bearerToken(req);
    if (!token && allowQueryToken && typeof req.query.token === 'string') token = req.query.token;
    if (!token) return null;
    const userId = verifyToken(token, config.jwtSecret);
    if (!userId) return null;
    const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    return exists ? userId : null;
  };

  const requireAuth = (req: Request, res: Response, next: NextFunction): void => {
    const userId = resolveUser(req);
    if (!userId) {
      res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token.' } });
      return;
    }
    res.locals.userId = userId;
    next();
  };

  // ── Public endpoints ────────────────────────────────────────────────────────

  app.get('/api/health', (_req, res) => {
    const restaurants = (db.prepare('SELECT COUNT(*) AS c FROM restaurants').get() as { c: number }).c;
    const dishes = (db.prepare('SELECT COUNT(*) AS c FROM dishes').get() as { c: number }).c;
    res.json({
      ok: true,
      service: 'twiggy-genie',
      version: '1.0.0',
      restaurants,
      dishes,
      agent: 'deterministic-policy-planner',
      time: new Date().toISOString(),
    });
  });

  app.post('/api/auth/signup', (req, res) => {
    const body = req.body ?? {};
    if (typeof body.password !== 'string' || body.password.length < 8) {
      throw new AppError('VALIDATION_ERROR', 'Password must be at least 8 characters.');
    }
    const user = createUser(db, {
      email: body.email,
      password: body.password,
      name: body.name,
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      budget: body.budget,
      address: body.address,
    });
    const token = signToken(user.id, config.jwtSecret, config.jwtExpiresIn);
    res.status(201).json({ ok: true, token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const body = req.body ?? {};
    const user = authenticate(db, body.email, body.password);
    const token = signToken(user.id, config.jwtSecret, config.jwtExpiresIn);
    res.json({ ok: true, token, user });
  });

  /**
   * Evaluation contract: create a fresh user for the supplied profile and return
   * a bearer token usable as the MCP bearer token. No auth required.
   */
  app.post('/api/eval/token', (req, res) => {
    const body = req.body ?? {};
    const profile = body.profile && typeof body.profile === 'object' ? body.profile : body;
    const user = createUser(db, {
      email: `eval_${Date.now()}_${Math.random().toString(36).slice(2, 10)}@eval.twiggy.local`,
      name: 'Eval User',
      diet: profile.diet ?? 'nonveg',
      allergens: profile.allergens ?? [],
      city: profile.city ?? 'Bengaluru',
      budget: profile.budget ?? 500,
      isEval: true,
    });
    const token = signToken(user.id, config.jwtSecret, config.jwtExpiresIn);
    res.json({ token });
  });

  // ── Authenticated profile ───────────────────────────────────────────────────

  app.get('/api/me', requireAuth, (_req, res) => {
    const userId = res.locals.userId as string;
    const user = getPublicProfile(db, userId);
    const orders = (db.prepare('SELECT COUNT(*) AS c FROM orders WHERE user_id = ?').get(userId) as { c: number }).c;
    const conversations = (db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE user_id = ?').get(userId) as { c: number }).c;
    res.json({ ok: true, user, stats: { orders, conversations } });
  });

  app.put('/api/me', requireAuth, (req, res) => {
    const userId = res.locals.userId as string;
    const user = updateProfile(db, userId, req.body ?? {});
    res.json({ ok: true, user });
  });

  // ── Genie agent: conversations, streaming chat, time/weather suggestions ────

  app.get('/api/conversations', requireAuth, (_req, res) => {
    res.json({ ok: true, conversations: listConversations(db, res.locals.userId as string) });
  });

  app.post('/api/conversations', requireAuth, (req, res) => {
    const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim() : 'New chat';
    const conversation = createConversation(db, res.locals.userId as string, title);
    res.status(201).json({ ok: true, conversation });
  });

  app.get('/api/conversations/:id', requireAuth, (req, res) => {
    const conversation = getConversation(db, res.locals.userId as string, String(req.params.id));
    res.json({ ok: true, conversation });
  });

  app.delete('/api/conversations/:id', requireAuth, (req, res) => {
    const deleted = deleteConversation(db, res.locals.userId as string, String(req.params.id));
    if (!deleted) {
      res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/chat', requireAuth, async (req, res) => {
    const userId = res.locals.userId as string;
    const body = req.body ?? {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'message is required.' } });
      return;
    }
    if (message.length > 2000) {
      res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'message is too long (max 2000 characters).' } });
      return;
    }

    let conversationId = typeof body.conversation_id === 'string' ? body.conversation_id : '';
    let created = false;
    try {
      if (conversationId) {
        getConversation(db, userId, conversationId);
      } else {
        const conv = createConversation(db, userId);
        conversationId = conv.id;
        created = true;
      }
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).json({ ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      throw error;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let closed = false;
    res.on('close', () => {
      closed = true;
    });
    const send = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send('conversation', { conversation_id: conversationId, created });
    try {
      const reply = agent.handleMessage(userId, conversationId, message, (event) => {
        if (event.type === 'tool_call') send('tool_call', event.trace);
      });
      send('cart', reply.cart);
      const chunks = chunkText(reply.text);
      for (const chunk of chunks) {
        if (closed) break;
        send('text_delta', { delta: chunk });
        if (config.streamDelayMs > 0) await sleep(config.streamDelayMs);
      }
      send('done', {
        conversation_id: reply.conversationId,
        message: reply.message,
        meta: reply.meta,
        cart: reply.cart,
        text: reply.text,
      });
    } catch (error) {
      if (error instanceof AppError) {
        send('error', { code: error.code, message: error.message });
      } else {
        console.error('[chat] failed', error);
        send('error', { code: 'INTERNAL_ERROR', message: 'Something went wrong while replying.' });
      }
    }
    if (!closed && !res.writableEnded) res.end();
  });

  app.get('/api/suggestions', requireAuth, async (_req, res, next) => {
    try {
      const profile = getPublicProfile(db, res.locals.userId as string);
      const suggestions = await getSuggestions(commerce, profile);
      res.json({ ok: true, suggestions });
    } catch (error) {
      next(error);
    }
  });

  // ── Commerce API (same service + guardrails as MCP tools) ───────────────────

  app.get('/api/restaurants', requireAuth, (req, res) => {
    const q = req.query;
    const input = {
      query: typeof q.query === 'string' ? q.query : undefined,
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      restaurant_id: typeof q.restaurant_id === 'string' ? q.restaurant_id : undefined,
      max_price: parseNumber(q.max_price),
      min_price: parseNumber(q.min_price),
      min_rating: parseNumber(q.min_rating),
      max_eta_minutes: parseNumber(q.max_eta_minutes),
      max_spice_level: parseNumber(q.max_spice_level),
      min_spice_level: parseNumber(q.min_spice_level),
      veg: parseBool(q.veg),
      jain_friendly: parseBool(q.jain_friendly),
      exclude_allergens:
        typeof q.exclude_allergens === 'string' && q.exclude_allergens.length > 0 ? q.exclude_allergens.split(',') : undefined,
      open_only: parseBool(q.open_only),
      sort_by: typeof q.sort_by === 'string' ? q.sort_by : undefined,
      limit: parseNumber(q.limit),
      dishes_per_restaurant: parseNumber(q.dishes_per_restaurant),
    };
    sendToolResult(res, tools.execute('search_restaurants', input, res.locals.userId as string));
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('get_menu', { restaurant_id: req.params.id }, res.locals.userId as string));
  });

  app.get('/api/cart', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('view_cart', {}, res.locals.userId as string));
  });

  app.post('/api/cart/items', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('add_to_cart', req.body ?? {}, res.locals.userId as string));
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req, res) => {
    sendToolResult(
      res,
      tools.execute('update_cart_item', { dish_id: req.params.dishId, quantity: Number(req.body?.quantity) }, res.locals.userId as string),
    );
  });

  app.delete('/api/cart/items/:dishId', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('remove_from_cart', { dish_id: req.params.dishId }, res.locals.userId as string));
  });

  app.delete('/api/cart', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('clear_cart', {}, res.locals.userId as string));
  });

  app.post('/api/cart/preview', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('preview_order', {}, res.locals.userId as string));
  });

  const guestKeyOf = (req: Request): string | null => {
    const header = req.headers['x-group-guest'];
    if (typeof header === 'string' && header.trim()) return header.trim();
    if (typeof req.query.guest_key === 'string' && req.query.guest_key.trim()) return req.query.guest_key.trim();
    return null;
  };

  app.post('/api/groups', requireAuth, (req, res) => {
    const group = groups.create(res.locals.userId as string);
    res.status(201).json({ ok: true, group });
  });

  app.get('/api/groups/:token', (req, res) => {
    const viewer = resolveUser(req);
    const group = groups.get(String(req.params.token), viewer, guestKeyOf(req));
    res.json({ ok: true, group });
  });

  app.post('/api/groups/:token/items', (req, res) => {
    const viewer = resolveUser(req);
    const body = req.body ?? {};
    const group = groups.addItem(
      String(req.params.token),
      { ...body, guest_key: body.guest_key ?? guestKeyOf(req) },
      viewer,
    );
    res.status(201).json({ ok: true, group });
  });

  app.patch('/api/groups/:token/items/:itemId', (req, res) => {
    const viewer = resolveUser(req);
    const body = req.body ?? {};
    const group = groups.updateItem(
      String(req.params.token),
      String(req.params.itemId),
      body.quantity,
      viewer,
      body.guest_key ?? guestKeyOf(req),
    );
    res.json({ ok: true, group });
  });

  app.post('/api/groups/:token/import', requireAuth, (req, res) => {
    const cart = groups.importToHostCart(res.locals.userId as string, String(req.params.token));
    res.json({ ok: true, cart });
  });

  app.post('/api/orders', requireAuth, (req, res) => {
    sendToolResult(res, tools.execute('place_order', req.body ?? {}, res.locals.userId as string));
  });

  app.get('/api/orders', requireAuth, (req, res) => {
    res.json({ ok: true, orders: commerce.listOrders(res.locals.userId as string) });
  });

  app.get('/api/orders/:id', requireAuth, (req, res) => {
    try {
      const order = commerce.trackOrder(res.locals.userId as string, String(req.params.id));
      res.json({ ok: true, order });
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).json({ ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      throw error;
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req, res) => {
    try {
      const order = commerce.cancelOrder(res.locals.userId as string, String(req.params.id), req.body?.reason);
      res.json({ ok: true, order });
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).json({ ok: false, error: { code: error.code, message: error.message, details: error.details } });
        return;
      }
      throw error;
    }
  });

  /** Server-Sent Events stream of live order status updates. */
  app.get('/api/orders/:id/events', (req, res) => {
    const userId = resolveUser(req, true);
    if (!userId) {
      res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token.' } });
      return;
    }
    const orderId = String(req.params.id);
    let initial;
    try {
      initial = commerce.trackOrder(userId, orderId);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).json({ ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      throw error;
    }
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let closed = false;
    const writeOrder = (order: unknown) => {
      if (closed || res.writableEnded) return;
      res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
    };
    const finish = () => {
      if (closed) return;
      closed = true;
      cleanup();
      if (!res.writableEnded) res.end();
    };
    const listener = (payload: { orderId: string; userId: string }) => {
      if (payload.orderId !== orderId || payload.userId !== userId) return;
      try {
        const latest = commerce.getOrder(userId, orderId, false);
        writeOrder(latest);
        if (latest.status === 'DELIVERED' || latest.status === 'CANCELLED') finish();
      } catch {
        finish();
      }
    };
    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(': ping\n\n');
    }, 10_000);
    const cleanup = () => {
      clearInterval(heartbeat);
      commerce.events.off('order', listener);
    };
    commerce.events.on('order', listener);
    req.on('close', () => {
      closed = true;
      cleanup();
    });
    writeOrder(initial);
    if (initial.status === 'DELIVERED' || initial.status === 'CANCELLED') finish();
  });

  // ── MCP Streamable HTTP endpoint ────────────────────────────────────────────

  app.post('/mcp', async (req, res) => {
    const userId = resolveUser(req);
    if (!userId) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-genie"');
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized: send Authorization: Bearer <token>. Get a test token from POST /api/eval/token.' },
        id: null,
      });
      return;
    }
    const server = buildMcpServer(tools, userId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('[mcp] request failed', error);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal MCP error' }, id: null });
      }
    }
  });

  const methodNotAllowed = (req: Request, res: Response) => {
    const userId = resolveUser(req);
    if (!userId) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-genie"');
      res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
      return;
    }
    res.setHeader('Allow', 'POST');
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. This stateless MCP endpoint accepts POST only.' }, id: null });
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  // ── Static web app (production build) ───────────────────────────────────────

  const indexHtml = path.join(config.staticDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(config.staticDir, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path === '/mcp') return next();
      if (!req.accepts('html')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  // ── Fallbacks + error handling ──────────────────────────────────────────────

  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'API route not found.' } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ ok: false, error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON.' } });
      return;
    }
    console.error('[server] unhandled error', err);
    res.status(500).json({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
  });

  let timer: NodeJS.Timeout | null = null;
  if (overrides.startSimulator !== false) {
    const tickMs = Math.max(10, Math.min(config.simulatorStepMs, 1000));
    timer = setInterval(() => {
      try {
        commerce.advanceDueOrders();
      } catch (error) {
        console.error('[simulator] tick failed', error);
      }
    }, tickMs);
    timer.unref?.();
  }

  const close = () => {
    if (timer) clearInterval(timer);
    timer = null;
    commerce.events.removeAllListeners();
    try {
      db.close();
    } catch {
      // already closed
    }
  };

  return { app, config, db, commerce, tools, agent, close };
}
