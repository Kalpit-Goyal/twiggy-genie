import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  cancelOrder as apiCancelOrder,
  clearCart as apiClearCart,
  deleteConversation as apiDeleteConversation,
  getCart,
  getConversation,
  getMe,
  getOrders,
  getSuggestions,
  listConversations,
  removeCartItem,
  streamChat,
  updateCartItem,
} from './api';
import { AuthScreen } from './components/AuthScreen';
import { ChatPanel } from './components/ChatPanel';
import { ProfileModal } from './components/ProfileModal';
import { RightPanel, type PanelTab } from './components/RightPanel';
import { Sidebar } from './components/Sidebar';
import type {
  AgentMeta,
  Cart,
  ChatMessage,
  ConversationSummary,
  Order,
  Suggestions,
  UserProfile,
} from './types';
import { primeVoices, speakText, stopSpeaking } from './voice';

const TOKEN_KEY = 'twiggy_token';
const VOICE_OUT_KEY = 'twiggy_voice_out';

export function App() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem(TOKEN_KEY));
    } catch {
      return false;
    }
  });

  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  // Data
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null);
  const convIdRef = useRef<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const ordersRef = useRef<Order[]>([]);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);

  // UI state
  const [streaming, setStreaming] = useState(false);
  const streamingRef = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>('cart');
  const [profileOpen, setProfileOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [voiceOut, setVoiceOut] = useState<boolean>(() => {
    try {
      return localStorage.getItem(VOICE_OUT_KEY) === '1';
    } catch {
      return false;
    }
  });
  const voiceOutRef = useRef(voiceOut);
  voiceOutRef.current = voiceOut;
  const [speaking, setSpeaking] = useState(false);
  const [sseTick, setSseTick] = useState(0);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const logout = useCallback(() => {
    stopSpeaking();
    setSpeaking(false);
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      // ignore storage failures
    }
    setToken(null);
    tokenRef.current = null;
    setUser(null);
    setConversations([]);
    setCurrentConversationId(null);
    convIdRef.current = null;
    setMessages([]);
    setCart(null);
    setOrders([]);
    ordersRef.current = [];
    setActiveOrderId(null);
    setSuggestions(null);
    setSidebarOpen(false);
    setPanelOpen(false);
    setProfileOpen(false);
    streamingRef.current = false;
    setStreaming(false);
  }, []);

  // Validate a stored session on boot.
  useEffect(() => {
    const stored = tokenRef.current;
    if (!stored) {
      setBooting(false);
      return;
    }
    let cancelled = false;
    getMe(stored)
      .then((res) => {
        if (!cancelled) setUser(res.user);
      })
      .catch(() => {
        if (!cancelled) {
          try {
            localStorage.removeItem(TOKEN_KEY);
          } catch {
            // ignore
          }
          setToken(null);
          tokenRef.current = null;
        }
      })
      .finally(() => {
        if (!cancelled) setBooting(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    primeVoices();
  }, []);

  const refreshConversations = useCallback(async () => {
    const t = tokenRef.current;
    if (!t) return;
    try {
      const res = await listConversations(t);
      setConversations(res.conversations);
    } catch {
      // Sidebar refresh is best-effort.
    }
  }, []);

  const refreshOrders = useCallback(async (preferredOrderId?: string) => {
    const t = tokenRef.current;
    if (!t) return;
    try {
      const res = await getOrders(t);
      ordersRef.current = res.orders;
      setOrders(res.orders);
      if (preferredOrderId) {
        setActiveOrderId(preferredOrderId);
        setPanelTab('orders');
        setPanelOpen(true);
        setSseTick((x) => x + 1);
      }
    } catch {
      // Orders refresh is best-effort.
    }
  }, []);

  // Load dashboard data once a user is signed in.
  const userId = user?.id ?? null;
  useEffect(() => {
    const t = tokenRef.current;
    if (!t || !userId) return;
    let cancelled = false;
    (async () => {
      try {
        const [convRes, cartData, ordersRes, suggestionsRes] = await Promise.all([
          listConversations(t),
          getCart(t),
          getOrders(t),
          getSuggestions(t).catch(() => null),
        ]);
        if (cancelled) return;
        setConversations(convRes.conversations);
        setCart(cartData);
        ordersRef.current = ordersRes.orders;
        setOrders(ordersRes.orders);
        if (suggestionsRes) setSuggestions(suggestionsRes.suggestions);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) logout();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, logout]);

  // Live order tracking via SSE for the selected order.
  useEffect(() => {
    if (!activeOrderId || !token) return;
    const current = ordersRef.current.find((o) => o.order_id === activeOrderId);
    if (current && (current.status === 'DELIVERED' || current.status === 'CANCELLED')) return;
    let source: EventSource;
    try {
      source = new EventSource(`/api/orders/${encodeURIComponent(activeOrderId)}/events?token=${encodeURIComponent(token)}`);
    } catch {
      return;
    }
    const onUpdate = (event: Event) => {
      const messageEvent = event as MessageEvent<string>;
      try {
        const order = JSON.parse(messageEvent.data) as Order;
        ordersRef.current = ordersRef.current.map((o) => (o.order_id === order.order_id ? order : o));
        setOrders((prev) => prev.map((o) => (o.order_id === order.order_id ? order : o)));
        if (order.status === 'DELIVERED' || order.status === 'CANCELLED') source.close();
      } catch {
        // Ignore malformed frames.
      }
    };
    source.addEventListener('order_update', onUpdate);
    source.onerror = () => {
      // Stop EventSource's automatic reconnect loop; the tracker can be reopened manually.
      source.close();
    };
    return () => {
      source.removeEventListener('order_update', onUpdate);
      source.close();
    };
  }, [activeOrderId, token, sseTick]);

  const handleAuthed = useCallback((newToken: string, newUser: UserProfile) => {
    try {
      localStorage.setItem(TOKEN_KEY, newToken);
    } catch {
      // ignore storage failures
    }
    setToken(newToken);
    tokenRef.current = newToken;
    setUser(newUser);
    setMessages([]);
    setCurrentConversationId(null);
    convIdRef.current = null;
  }, []);

  const toggleVoiceOut = useCallback(() => {
    setVoiceOut((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(VOICE_OUT_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      voiceOutRef.current = next;
      if (!next) {
        stopSpeaking();
        setSpeaking(false);
      }
      return next;
    });
  }, []);

  const sendMessage = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || streamingRef.current) return;
      const activeToken = tokenRef.current;
      if (!activeToken) return;

      stopSpeaking();
      setSpeaking(false);
      setSidebarOpen(false);
      streamingRef.current = true;
      setStreaming(true);

      const stamp = Date.now();
      const userLocalId = `local_user_${stamp}`;
      const assistantLocalId = `local_assistant_${stamp}`;
      setMessages((prev) => [
        ...prev,
        { id: userLocalId, role: 'user', content: text, created_at: new Date().toISOString() },
        {
          id: assistantLocalId,
          role: 'assistant',
          content: '',
          tool_calls: [],
          streaming: true,
          created_at: new Date().toISOString(),
        },
      ]);

      let accText = '';
      let finished = false;
      try {
        await streamChat(activeToken, convIdRef.current, text, {
          onConversation: (info) => {
            convIdRef.current = info.conversation_id;
            setCurrentConversationId(info.conversation_id);
          },
          onToolCall: (trace) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantLocalId ? { ...m, tool_calls: [...(m.tool_calls ?? []), trace] } : m,
              ),
            );
          },
          onCart: (nextCart) => {
            if (nextCart) setCart(nextCart);
          },
          onTextDelta: (delta) => {
            accText += delta;
            setMessages((prev) => prev.map((m) => (m.id === assistantLocalId ? { ...m, content: accText } : m)));
          },
          onDone: (data) => {
            finished = true;
            convIdRef.current = data.conversation_id;
            setCurrentConversationId(data.conversation_id);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantLocalId
                  ? {
                      id: data.message.id,
                      role: 'assistant',
                      content: data.text,
                      tool_calls: data.message.tool_calls ?? [],
                      meta: (data.meta ?? {}) as AgentMeta,
                      created_at: data.message.created_at,
                    }
                  : m,
              ),
            );
            setCart(data.cart);
            void refreshConversations();
            const meta = data.meta ?? ({} as AgentMeta);
            if (meta.type === 'order_placed' && typeof meta.order_id === 'string') {
              void refreshOrders(meta.order_id);
            } else if (meta.type === 'order_cancelled') {
              void refreshOrders();
            }
            if (voiceOutRef.current) {
              setSpeaking(true);
              speakText(data.text, { onEnd: () => setSpeaking(false) });
            }
          },
          onError: (err) => {
            finished = true;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantLocalId
                  ? { ...m, content: `⚠️ ${err.message}`, streaming: false }
                  : m,
              ),
            );
          },
        });
        if (!finished) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantLocalId
                ? {
                    ...m,
                    streaming: false,
                    content: m.content || '⚠️ The reply was cut short. Please try again.',
                  }
                : m,
            ),
          );
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          logout();
          return;
        }
        const message = error instanceof ApiError ? error.message : 'Something went wrong while talking to Genie.';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantLocalId ? { ...m, content: `⚠️ ${message}`, streaming: false } : m,
          ),
        );
      } finally {
        streamingRef.current = false;
        setStreaming(false);
        // Any local message still flagged as streaming is finalized here.
        setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
      }
    },
    [logout, refreshConversations, refreshOrders],
  );

  const handleNewChat = useCallback(() => {
    if (streamingRef.current) return;
    setCurrentConversationId(null);
    convIdRef.current = null;
    setMessages([]);
    setSidebarOpen(false);
  }, []);

  const handleSelectConversation = useCallback(async (id: string) => {
    if (streamingRef.current) return;
    const t = tokenRef.current;
    if (!t) return;
    try {
      const res = await getConversation(t, id);
      setCurrentConversationId(res.conversation.id);
      convIdRef.current = res.conversation.id;
      setMessages(
        res.conversation.messages.map((m) => ({
          ...m,
          meta: (m.meta ?? {}) as AgentMeta,
        })),
      );
      setSidebarOpen(false);
    } catch (error) {
      notify(error instanceof ApiError ? error.message : 'Could not open that conversation.');
    }
  }, [notify]);

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      if (streamingRef.current) return;
      const t = tokenRef.current;
      if (!t) return;
      try {
        await apiDeleteConversation(t, id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (convIdRef.current === id) {
          setCurrentConversationId(null);
          convIdRef.current = null;
          setMessages([]);
        }
      } catch (error) {
        notify(error instanceof ApiError ? error.message : 'Could not delete that conversation.');
      }
    },
    [notify],
  );

  const handleUpdateQuantity = useCallback(async (dishId: string, quantity: number) => {
    const t = tokenRef.current;
    if (!t) return;
    const next = await updateCartItem(t, dishId, quantity);
    setCart(next);
  }, []);

  const handleRemoveItem = useCallback(async (dishId: string) => {
    const t = tokenRef.current;
    if (!t) return;
    const next = await removeCartItem(t, dishId);
    setCart(next);
  }, []);

  const handleClearCart = useCallback(async () => {
    const t = tokenRef.current;
    if (!t) return;
    const next = await apiClearCart(t);
    setCart(next);
  }, []);

  const handleCancelOrder = useCallback(
    async (orderId: string) => {
      const t = tokenRef.current;
      if (!t) return;
      const res = await apiCancelOrder(t, orderId);
      ordersRef.current = ordersRef.current.map((o) => (o.order_id === res.order.order_id ? res.order : o));
      setOrders((prev) => prev.map((o) => (o.order_id === res.order.order_id ? res.order : o)));
      setSseTick((x) => x + 1);
      notify(`Order ${res.order.order_id} cancelled.`);
    },
    [notify],
  );

  const handleTrackOrder = useCallback(
    (orderId: string) => {
      setActiveOrderId(orderId);
      setPanelTab('orders');
      setPanelOpen(true);
      setSseTick((x) => x + 1);
    },
    [],
  );

  const handleProfileSaved = useCallback(
    (updated: UserProfile) => {
      setUser(updated);
      setProfileOpen(false);
      notify('Profile updated — Genie will use your new preferences.');
      const t = tokenRef.current;
      if (!t) return;
      getSuggestions(t)
        .then((res) => setSuggestions(res.suggestions))
        .catch(() => undefined);
      getCart(t)
        .then(setCart)
        .catch(() => undefined);
    },
    [notify],
  );

  if (booting) {
    return (
      <div className="boot-screen">
        <div className="boot-mark">
          <span className="brand-mark">G</span>
        </div>
        <p>Warming up the kitchen…</p>
      </div>
    );
  }

  if (!token || !user) {
    return <AuthScreen onAuthed={handleAuthed} />;
  }

  const activeOrder = activeOrderId ? orders.find((o) => o.order_id === activeOrderId) ?? null : null;
  const activeConversation = currentConversationId
    ? conversations.find((c) => c.id === currentConversationId) ?? null
    : null;
  const chatTitle = activeConversation?.title ?? (messages.length > 0 ? 'Chat with Genie' : 'New chat');

  return (
    <div className="app-shell">
      <Sidebar
        user={user}
        conversations={conversations}
        activeId={currentConversationId}
        open={sidebarOpen}
        busy={streaming}
        onSelect={handleSelectConversation}
        onNew={handleNewChat}
        onDelete={handleDeleteConversation}
        onOpenProfile={() => {
          setProfileOpen(true);
          setSidebarOpen(false);
        }}
        onLogout={logout}
        onClose={() => setSidebarOpen(false)}
      />

      <ChatPanel
        user={user}
        title={chatTitle}
        messages={messages}
        streaming={streaming}
        cartCount={cart?.item_count ?? 0}
        suggestions={suggestions}
        voiceOut={voiceOut}
        speaking={speaking}
        onToggleVoiceOut={toggleVoiceOut}
        onSend={sendMessage}
        onOpenSidebar={() => setSidebarOpen(true)}
        onOpenPanel={() => setPanelOpen(true)}
        onTrackOrder={handleTrackOrder}
        onNotify={notify}
      />

      <RightPanel
        cart={cart}
        orders={orders}
        activeOrder={activeOrder}
        activeOrderId={activeOrderId}
        tab={panelTab}
        open={panelOpen}
        onTabChange={setPanelTab}
        onClose={() => setPanelOpen(false)}
        onSelectOrder={(id) => {
          setActiveOrderId(id);
          setSseTick((x) => x + 1);
        }}
        onBackToOrders={() => setActiveOrderId(null)}
        onUpdateQuantity={handleUpdateQuantity}
        onRemoveItem={handleRemoveItem}
        onClearCart={handleClearCart}
        onCancelOrder={handleCancelOrder}
        onSendMessage={sendMessage}
        onError={notify}
        onRefreshOrders={() => refreshOrders()}
      />

      {(sidebarOpen || panelOpen) && (
        <button
          type="button"
          className="backdrop"
          aria-label="Close panels"
          onClick={() => {
            setSidebarOpen(false);
            setPanelOpen(false);
          }}
        />
      )}

      {profileOpen && (
        <ProfileModal
          token={token}
          user={user}
          onClose={() => setProfileOpen(false)}
          onSaved={handleProfileSaved}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
