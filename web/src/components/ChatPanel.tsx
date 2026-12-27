import {
  Bike,
  Check,
  ChevronDown,
  Clock,
  CloudSun,
  Flame,
  Leaf,
  MapPin,
  Menu,
  Mic,
  MicOff,
  PanelRight,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  allergenLabel,
  DIET_LABELS,
  formatINR,
  formatTime,
  spiceWord,
  summarizeToolArguments,
  summarizeToolResult,
  type AgentMeta,
  type ChatMessage,
  type Suggestions,
  type ToolTrace,
  type UserProfile,
} from '../types';
import {
  createVoiceRecognizer,
  isVoiceInputSupported,
  isVoiceOutputSupported,
  type VoiceRecognizer,
} from '../voice';

interface ChatPanelProps {
  user: UserProfile;
  title: string;
  messages: ChatMessage[];
  streaming: boolean;
  cartCount: number;
  suggestions: Suggestions | null;
  voiceOut: boolean;
  speaking: boolean;
  onToggleVoiceOut: () => void;
  onSend: (text: string) => void | Promise<void>;
  onOpenSidebar: () => void;
  onOpenPanel: () => void;
  onTrackOrder: (orderId: string) => void;
  onNotify: (message: string) => void;
}

function prettyJson(value: unknown, maxLength = 4200): string {
  try {
    const text = JSON.stringify(value, null, 2);
    if (!text) return '—';
    return text.length > maxLength ? `${text.slice(0, maxLength)}\n… (truncated)` : text;
  } catch {
    return String(value);
  }
}

function ToolTraceCard({ trace }: { trace: ToolTrace }) {
  const argSummary = summarizeToolArguments(trace.name, trace.arguments ?? {});
  const resultSummary = summarizeToolResult(trace.name, trace);
  return (
    <details className={`tool-card ${trace.ok ? 'ok' : 'err'}`}>
      <summary>
        <span className="tool-status" aria-hidden="true">
          {trace.ok ? <Check size={12} strokeWidth={3} /> : <X size={12} strokeWidth={3} />}
        </span>
        <code className="tool-name">{trace.name}</code>
        {argSummary && <span className="tool-args">{argSummary}</span>}
        <span className="tool-result">{resultSummary}</span>
        <span className="tool-time">{trace.duration_ms} ms</span>
        <ChevronDown size={14} className="tool-chevron" />
      </summary>
      <div className="tool-body">
        <div className="tool-block">
          <span className="tool-block-label">Arguments</span>
          <pre>{prettyJson(trace.arguments ?? {})}</pre>
        </div>
        {trace.ok ? (
          <div className="tool-block">
            <span className="tool-block-label">Result</span>
            <pre>{prettyJson(trace.result)}</pre>
          </div>
        ) : (
          <div className="tool-error">
            <strong>{trace.error?.code ?? 'ERROR'}</strong>
            <span>{trace.error?.message ?? 'Tool call failed.'}</span>
          </div>
        )}
      </div>
    </details>
  );
}

function ToolTraceList({ traces, streaming }: { traces: ToolTrace[]; streaming?: boolean }) {
  if (traces.length === 0) return null;
  return (
    <div className="tool-traces">
      <div className="tool-traces-head">
        <Wrench size={12} />
        {streaming ? 'Tool trace · running' : 'Tool trace'}
        <span className="tool-traces-count">{traces.length}</span>
      </div>
      {traces.map((trace) => (
        <ToolTraceCard key={trace.id} trace={trace} />
      ))}
    </div>
  );
}

function QuickActions({
  meta,
  onSend,
  onTrackOrder,
}: {
  meta: AgentMeta | undefined;
  onSend: (text: string) => void;
  onTrackOrder: (orderId: string) => void;
}) {
  const type = meta?.type;
  if (type === 'proposal' || type === 'confirm_above_budget') {
    return (
      <div className="quick-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => onSend('yes')}>
          <Check size={15} /> Yes, {type === 'confirm_above_budget' ? 'place it' : 'place order'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSend('no')}>
          Not yet
        </button>
      </div>
    );
  }
  if (type === 'order_placed' && typeof meta?.order_id === 'string') {
    return (
      <div className="quick-actions">
        <button type="button" className="btn btn-soft btn-sm" onClick={() => onTrackOrder(meta.order_id as string)}>
          <Bike size={15} /> Track order live
        </button>
      </div>
    );
  }
  if (type === 'refusal' && Array.isArray(meta?.alternatives) && meta.alternatives.length > 0) {
    return (
      <div className="quick-actions">
        {meta.alternatives.slice(0, 3).map((alt) => (
          <button
            key={alt.dish_id}
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => onSend(`Order ${alt.dish_name} from ${alt.restaurant_name}`)}
          >
            <Plus size={14} /> {alt.dish_name} · {formatINR(alt.price)}
          </button>
        ))}
      </div>
    );
  }
  return null;
}

function MarkdownText({ content }: { content: string }) {
  return (
    <div className="md">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}

export function ChatPanel({
  user,
  title,
  messages,
  streaming,
  cartCount,
  suggestions,
  voiceOut,
  speaking,
  onToggleVoiceOut,
  onSend,
  onOpenSidebar,
  onOpenPanel,
  onTrackOrder,
  onNotify,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const recognizerRef = useRef<VoiceRecognizer | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const voiceSupported = useMemo(() => isVoiceInputSupported(), []);
  const speechOutSupported = useMemo(() => isVoiceOutputSupported(), []);

  const firstName = user.name.split(/\s+/)[0] || 'there';
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, streaming]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

  useEffect(
    () => () => {
      recognizerRef.current?.abort();
    },
    [],
  );

  const stopListening = () => {
    recognizerRef.current?.stop();
    recognizerRef.current = null;
    setListening(false);
    setInterim('');
  };

  const send = (raw: string) => {
    const text = raw.trim();
    if (!text || streaming) return;
    if (listening) stopListening();
    void onSend(text);
  };

  const toggleMic = () => {
    if (streaming) return;
    if (listening) {
      stopListening();
      return;
    }
    if (!voiceSupported) {
      onNotify('Voice input needs Chrome or Edge (Web Speech API). You can keep typing instead.');
      return;
    }
    const recognizer = createVoiceRecognizer({
      onInterim: (text) => setInterim(text),
      onFinal: (text) => {
        setInterim('');
        setListening(false);
        recognizerRef.current = null;
        if (text.trim()) void onSend(text.trim());
      },
      onError: (message) => {
        onNotify(message);
        setInterim('');
      },
      onListeningChange: (isListening) => {
        setListening(isListening);
        if (!isListening) setInterim('');
      },
    });
    if (!recognizer) {
      onNotify('Voice input is not supported in this browser.');
      return;
    }
    recognizerRef.current = recognizer;
    setInterim('');
    recognizer.start();
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!input.trim() || streaming) return;
    const text = input;
    setInput('');
    send(text);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (input.trim() && !streaming) {
        const text = input;
        setInput('');
        send(text);
      }
    }
  };

  const starters = useMemo(() => {
    const biryaniPrompt =
      user.diet === 'nonveg'
        ? 'Chicken biryani for two'
        : user.diet === 'eggetarian'
          ? 'Egg biryani for two'
          : user.diet === 'veg'
            ? 'Veg dum biryani for two'
            : 'Jain-friendly lunch for two';
    return [
      {
        icon: <Flame size={17} />,
        title: 'Spicy & fast',
        text: 'Something spicy under ₹300, arrives in 30 minutes, no peanuts',
        prompt: 'Order something spicy under ₹300 that arrives in 30 minutes, no peanuts',
        tone: 'terracotta',
      },
      {
        icon: <Leaf size={17} />,
        title: 'Light veg dinner',
        text: 'Vegetarian, no dairy, under ₹350',
        prompt: 'A vegetarian dinner without dairy under ₹350',
        tone: 'green',
      },
      {
        icon: <Sparkles size={17} />,
        title: 'Jain & gluten-free',
        text: 'Simple, safe and satisfying',
        prompt: 'Jain food, gluten free',
        tone: 'gold',
      },
      {
        icon: <ShoppingBag size={17} />,
        title: 'For two',
        text: biryaniPrompt,
        prompt: biryaniPrompt,
        tone: 'plum',
      },
    ];
  }, [user.diet]);

  const activeChips = suggestions?.chips ?? [];

  return (
    <main className="chat-col">
      <header className="chat-header">
        <div className="chat-header-left">
          <button type="button" className="icon-btn menu-toggle" onClick={onOpenSidebar} aria-label="Open chats">
            <Menu size={19} />
          </button>
          <div className="chat-title-wrap">
            <h1 className="chat-title">{title || 'New chat'}</h1>
            <div className="profile-pills">
              <span className={`pill ${user.diet === 'veg' || user.diet === 'jain' ? 'pill-veg' : 'pill-diet'}`}>
                <Leaf size={12} /> {DIET_LABELS[user.diet] ?? user.diet}
              </span>
              <span className="pill">
                <MapPin size={12} /> {user.city}
              </span>
              {user.allergens.slice(0, 2).map((a) => (
                <span key={a} className="pill pill-allergen" title="Enforced in code on every order">
                  <ShieldCheck size={12} /> No {allergenLabel(a).toLowerCase()}
                </span>
              ))}
              {user.allergens.length > 2 && (
                <span className="pill pill-allergen" title={user.allergens.map(allergenLabel).join(', ')}>
                  +{user.allergens.length - 2}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="chat-header-actions">
          <button
            type="button"
            className={`voice-toggle ${voiceOut ? 'on' : ''}`}
            onClick={() => {
              if (!speechOutSupported && !voiceOut) {
                onNotify('Voice replies need a browser with speech synthesis.');
                return;
              }
              onToggleVoiceOut();
            }}
            title={voiceOut ? 'Voice replies on — click to mute' : 'Read Genie’s replies aloud'}
            aria-pressed={voiceOut}
          >
            {voiceOut ? <Volume2 size={16} className={speaking ? 'pulse' : ''} /> : <VolumeX size={16} />}
            <span className="voice-toggle-label">{voiceOut ? (speaking ? 'Speaking…' : 'Voice on') : 'Voice off'}</span>
          </button>
          <button type="button" className="panel-toggle" onClick={onOpenPanel} aria-label="Open cart and orders">
            <PanelRight size={17} />
            <span>Cart</span>
            {cartCount > 0 && <span className="badge">{cartCount}</span>}
          </button>
        </div>
      </header>

      <div className="chat-scroll" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="welcome">
            <span className="eyebrow">
              <Sparkles size={14} /> Your AI food concierge
            </span>
            <h2>
              What are you craving, <em>{firstName}</em>?
            </h2>
            <p className="welcome-lead">
              Tell me a dish, a cuisine, a budget or how you feel. I&apos;ll check your diet and allergies, show a
              cart preview, and only order after you say <strong>yes</strong>.
            </p>

            <div className="starter-grid">
              {starters.map((s) => (
                <button
                  key={s.title}
                  type="button"
                  className={`starter-card tone-${s.tone}`}
                  onClick={() => send(s.prompt)}
                  disabled={streaming}
                >
                  <span className="starter-icon">{s.icon}</span>
                  <span className="starter-title">{s.title}</span>
                  <span className="starter-text">{s.text}</span>
                </button>
              ))}
            </div>

            <div className="welcome-extra-row">
              <button type="button" className="text-link" onClick={() => send('Order my usual')} disabled={streaming}>
                <RotateCcw size={14} /> Order my usual
              </button>
              <button type="button" className="text-link" onClick={() => send('Where is my order?')} disabled={streaming}>
                <Bike size={14} /> Track my last order
              </button>
            </div>

            {suggestions && suggestions.picks.length > 0 && (
              <section className="picks-section" aria-label="Suggestions for right now">
                <div className="picks-head">
                  <span className="picks-badge">
                    <CloudSun size={15} /> {suggestions.slot_label} picks · {suggestions.weather.temperature_c}°C{' '}
                    {suggestions.weather.condition}
                    {suggestions.weather.source === 'live' ? ' · live' : ''}
                  </span>
                  <p>{suggestions.headline}</p>
                </div>
                <div className="pick-grid">
                  {suggestions.picks.map((pick) => (
                    <article key={pick.dish_id} className="pick-card">
                      <div className="pick-card-top">
                        <h3>{pick.dish_name}</h3>
                        <span className="pick-price">{formatINR(pick.price)}</span>
                      </div>
                      <p className="pick-restaurant">
                        {pick.restaurant_name} · {pick.cuisine}
                      </p>
                      <div className="pick-meta">
                        <span>
                          <Star size={12} /> {pick.rating.toFixed(1)}
                        </span>
                        <span>
                          <Clock size={12} /> {pick.eta_minutes} min
                        </span>
                        <span>
                          <Flame size={12} /> {spiceWord(pick.spice_level)}
                        </span>
                      </div>
                      <p className="pick-reason">{pick.reason}</p>
                      <button
                        type="button"
                        className="btn btn-soft btn-sm pick-btn"
                        onClick={() => send(`Order ${pick.dish_name} from ${pick.restaurant_name}`)}
                        disabled={streaming}
                      >
                        <Plus size={14} /> Order this
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : (
          <div className="messages">
            {messages.map((message, index) => {
              const isLast = index === messages.length - 1;
              if (message.role === 'user') {
                return (
                  <div key={message.id} className="msg user">
                    <div className="bubble-user">{message.content}</div>
                  </div>
                );
              }
              const traces = message.tool_calls ?? [];
              const isStreaming = Boolean(message.streaming);
              const showTyping = isStreaming && !message.content && traces.length === 0;
              return (
                <div key={message.id} className="msg assistant">
                  <div className="msg-avatar" aria-hidden="true">
                    <Sparkles size={15} />
                  </div>
                  <div className="msg-body">
                    <div className="msg-meta">
                      <span className="msg-author">Genie</span>
                      {message.created_at && <span className="msg-time">{formatTime(message.created_at)}</span>}
                      {isStreaming && <span className="msg-live">streaming</span>}
                    </div>
                    <ToolTraceList traces={traces} streaming={isStreaming} />
                    {showTyping && (
                      <div className="typing" aria-label="Genie is thinking">
                        <span />
                        <span />
                        <span />
                      </div>
                    )}
                    {message.content && (
                      <div className={`assistant-content ${isStreaming ? 'is-streaming' : ''}`}>
                        <MarkdownText content={message.content} />
                        {isStreaming && <span className="stream-cursor" aria-hidden="true" />}
                      </div>
                    )}
                    {!isStreaming && isLast && (
                      <QuickActions
                        meta={message.meta}
                        onSend={send}
                        onTrackOrder={onTrackOrder}
                      />
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {messages.length > 0 && activeChips.length > 0 && (
          <div className="chips-row" aria-label="Suggested prompts">
            {activeChips.map((chip) => (
              <button
                key={chip}
                type="button"
                className="chip"
                onClick={() => send(chip)}
                disabled={streaming}
              >
                <Sparkles size={12} /> {chip}
              </button>
            ))}
          </div>
        )}

        {listening && (
          <div className="voice-listening" role="status">
            <span className="rec-dot" />
            <span className="voice-listening-text">
              {interim ? `“${interim}”` : 'Listening… speak now'}
            </span>
            <button type="button" className="voice-cancel" onClick={stopListening}>
              Cancel
            </button>
          </div>
        )}

        <form className="composer" onSubmit={handleSubmit}>
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            maxLength={2000}
            placeholder={
              listening
                ? 'Listening…'
                : streaming
                  ? 'Genie is replying…'
                  : 'Ask Genie for a dish, e.g. “spicy under ₹300, no peanuts”'
            }
            disabled={streaming}
            aria-label="Message Genie"
          />
          <button
            type="button"
            className={`composer-icon mic-btn ${listening ? 'listening' : ''}`}
            onClick={toggleMic}
            disabled={streaming}
            aria-label={listening ? 'Stop listening' : 'Speak to Genie'}
            title={voiceSupported ? (listening ? 'Stop listening' : 'Speak to Genie') : 'Voice input needs Chrome or Edge'}
          >
            {listening ? <MicOff size={19} /> : <Mic size={19} />}
          </button>
          <button
            type="submit"
            className="composer-send"
            disabled={streaming || !input.trim()}
            aria-label="Send message"
            title="Send"
          >
            {streaming ? <span className="send-spinner" /> : <Send size={18} />}
          </button>
        </form>
        <p className="composer-hint">
          <ShieldCheck size={12} /> Allergens, diet and the ₹2,000+ double-confirm guardrail are enforced in code.
          Press <kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line.
        </p>
      </div>
    </main>
  );
}
