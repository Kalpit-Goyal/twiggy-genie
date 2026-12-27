import type {
  AgentMeta,
  Cart,
  ChatMessage,
  Conversation,
  ConversationSummary,
  Order,
  Suggestions,
  ToolTrace,
  UserProfile,
} from './types';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = 'REQUEST_FAILED', status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

interface RequestOptions {
  method?: string;
  token?: string | null;
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('Cannot reach the Twiggy server. Is it running?', 'NETWORK_ERROR', 0);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(err?.message ?? `Request failed (${res.status})`, err?.code ?? 'REQUEST_FAILED', res.status);
  }
  return data as T;
}

export async function login(email: string, password: string): Promise<{ token: string; user: UserProfile }> {
  return request('/api/auth/login', { method: 'POST', body: { email, password } });
}

export interface SignupPayload {
  name: string;
  email: string;
  password: string;
  city: string;
  diet: string;
  budget?: number;
  allergens?: string[];
}

export async function signup(payload: SignupPayload): Promise<{ token: string; user: UserProfile }> {
  return request('/api/auth/signup', { method: 'POST', body: payload });
}

export async function getMe(token: string): Promise<{ user: UserProfile; stats: { orders: number; conversations: number } }> {
  return request('/api/me', { token });
}

export async function updateMe(token: string, payload: Record<string, unknown>): Promise<{ user: UserProfile }> {
  return request('/api/me', { method: 'PUT', token, body: payload });
}

export async function listConversations(token: string): Promise<{ conversations: ConversationSummary[] }> {
  return request('/api/conversations', { token });
}

export async function getConversation(token: string, id: string): Promise<{ conversation: Conversation }> {
  return request(`/api/conversations/${encodeURIComponent(id)}`, { token });
}

export async function deleteConversation(token: string, id: string): Promise<void> {
  await request(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE', token });
}

export async function getCart(token: string): Promise<Cart> {
  const res = await request<{ ok: true } & Cart>('/api/cart', { token });
  const { ok: _ok, ...cart } = res;
  return cart;
}

export async function updateCartItem(token: string, dishId: string, quantity: number): Promise<Cart> {
  const res = await request<{ ok: true } & Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
    method: 'PATCH',
    token,
    body: { quantity },
  });
  const { ok: _ok, ...cart } = res;
  return cart;
}

export async function removeCartItem(token: string, dishId: string): Promise<Cart> {
  const res = await request<{ ok: true } & Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
    method: 'DELETE',
    token,
  });
  const { ok: _ok, ...cart } = res;
  return cart;
}

export async function clearCart(token: string): Promise<Cart> {
  const res = await request<{ ok: true } & Cart>('/api/cart', { method: 'DELETE', token });
  const { ok: _ok, ...cart } = res;
  return cart;
}

export async function getOrders(token: string): Promise<{ orders: Order[] }> {
  return request('/api/orders', { token });
}

export async function cancelOrder(token: string, orderId: string, reason = 'Cancelled by user in web app'): Promise<{ order: Order }> {
  return request(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST', token, body: { reason } });
}

export async function getSuggestions(token: string): Promise<{ suggestions: Suggestions }> {
  return request('/api/suggestions', { token });
}

export interface ChatStreamCallbacks {
  onConversation?: (data: { conversation_id: string; created: boolean }) => void;
  onToolCall?: (trace: ToolTrace) => void;
  onCart?: (cart: Cart | null) => void;
  onTextDelta?: (delta: string) => void;
  onDone?: (data: {
    conversation_id: string;
    message: ChatMessage;
    meta: AgentMeta;
    cart: Cart | null;
    text: string;
  }) => void;
  onError?: (error: { code: string; message: string }) => void;
}

/**
 * Streams a Genie reply from POST /api/chat. The server sends Server-Sent Events:
 * conversation → tool_call* → cart → text_delta* → done (or error).
 */
export async function streamChat(
  token: string,
  conversationId: string | null,
  message: string,
  callbacks: ChatStreamCallbacks,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ conversation_id: conversationId ?? undefined, message }),
    });
  } catch {
    throw new ApiError('Cannot reach the Twiggy server. Check your connection and try again.', 'NETWORK_ERROR', 0);
  }

  if (!res.ok) {
    let data: { error?: { code?: string; message?: string } } | null = null;
    try {
      data = (await res.json()) as { error?: { code?: string; message?: string } };
    } catch {
      data = null;
    }
    throw new ApiError(data?.error?.message ?? `Chat failed (${res.status})`, data?.error?.code ?? 'CHAT_FAILED', res.status);
  }
  if (!res.body) throw new ApiError('Streaming is not supported in this browser.', 'STREAM_UNSUPPORTED', 500);

  const handleFrame = (frame: string) => {
    let event = 'message';
    const dataLines: string[] = [];
    for (const rawLine of frame.split('\n')) {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) return;
    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    switch (event) {
      case 'conversation':
        callbacks.onConversation?.(payload as { conversation_id: string; created: boolean });
        break;
      case 'tool_call':
        callbacks.onToolCall?.(payload as ToolTrace);
        break;
      case 'cart':
        callbacks.onCart?.(payload as Cart | null);
        break;
      case 'text_delta':
        callbacks.onTextDelta?.((payload as { delta?: string }).delta ?? '');
        break;
      case 'done':
        callbacks.onDone?.(
          payload as {
            conversation_id: string;
            message: ChatMessage;
            meta: AgentMeta;
            cart: Cart | null;
            text: string;
          },
        );
        break;
      case 'error':
        callbacks.onError?.(payload as { code: string; message: string });
        break;
      default:
        break;
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      handleFrame(frame);
      idx = buffer.indexOf('\n\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim().length > 0) handleFrame(buffer);
}

export interface GroupDish {
  id: string;
  name: string;
  price: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
  allowed_for_host: boolean;
  blocked_reasons: string[];
}

export interface GroupItem {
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

export interface SharedGroup {
  id: string;
  status: 'open' | 'expired';
  expires_at: string;
  is_host: boolean;
  host_name: string;
  host_diet: string;
  host_allergens: string[];
  restaurant: { id: string; name: string; city: string; cuisine: string; rating: number; is_open: boolean };
  items: GroupItem[];
  item_count: number;
  subtotal: number;
  currency: string;
  dishes: GroupDish[];
}

export async function createGroup(token: string): Promise<SharedGroup> {
  const res = await request<{ group: SharedGroup }>('/api/groups', { method: 'POST', token, body: {} });
  return res.group;
}

export async function getGroup(shareToken: string, authToken?: string | null, guestKey?: string | null): Promise<SharedGroup> {
  const query = guestKey ? `?guest_key=${encodeURIComponent(guestKey)}` : '';
  const res = await request<{ group: SharedGroup }>(`/api/groups/${encodeURIComponent(shareToken)}${query}`, { token: authToken });
  return res.group;
}

export async function addGroupItem(
  shareToken: string,
  body: { dish_id: string; quantity?: number; name?: string; guest_key?: string },
  authToken?: string | null,
): Promise<SharedGroup> {
  const res = await request<{ group: SharedGroup }>(`/api/groups/${encodeURIComponent(shareToken)}/items`, {
    method: 'POST',
    token: authToken,
    body,
  });
  return res.group;
}

export async function updateGroupItem(
  shareToken: string,
  itemId: string,
  quantity: number,
  authToken?: string | null,
  guestKey?: string | null,
): Promise<SharedGroup> {
  const res = await request<{ group: SharedGroup }>(`/api/groups/${encodeURIComponent(shareToken)}/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    token: authToken,
    body: { quantity, guest_key: guestKey ?? undefined },
  });
  return res.group;
}

export async function importGroup(shareToken: string, authToken: string): Promise<Cart> {
  const res = await request<{ cart: Cart }>(`/api/groups/${encodeURIComponent(shareToken)}/import`, {
    method: 'POST',
    token: authToken,
    body: {},
  });
  return res.cart;
}
