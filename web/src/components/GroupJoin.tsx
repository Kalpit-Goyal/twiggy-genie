import { ArrowLeft, Loader2, Minus, Plus, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  addGroupItem,
  getGroup,
  importGroup,
  updateGroupItem,
  type SharedGroup,
} from '../api';
import { allergenLabel, formatINR, type UserProfile } from '../types';

const GUEST_NAME_KEY = 'twiggy_guest_name';
const GUEST_KEY = 'twiggy_guest_key';

function readStorage(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore private-mode storage failures
  }
}

function ensureGuestKey(): string {
  const existing = readStorage(GUEST_KEY);
  if (/^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
  const next = `guest_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  writeStorage(GUEST_KEY, next);
  return next;
}

interface GroupJoinProps {
  shareToken: string;
  authToken: string | null;
  user: UserProfile | null;
  onHome: () => void;
  onImported: (message: string) => void;
}

export function GroupJoin({ shareToken, authToken, user, onHome, onImported }: GroupJoinProps) {
  const [group, setGroup] = useState<SharedGroup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState(() => readStorage(GUEST_NAME_KEY));
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const guestKey = useMemo(() => ensureGuestKey(), []);

  const reload = async () => {
    const next = await getGroup(shareToken, authToken, user ? null : guestKey);
    setGroup(next);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getGroup(shareToken, authToken, user ? null : guestKey)
      .then((next) => {
        if (!cancelled) {
          setGroup(next);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not open this share link.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [shareToken, authToken, user, guestKey]);

  const dishes = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = group?.dishes ?? [];
    if (!q) return list;
    return list.filter((dish) => dish.name.toLowerCase().includes(q));
  }, [group, query]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  };

  const addDish = (dishId: string) =>
    run(`add-${dishId}`, async () => {
      if (!user && name.trim().length < 2) {
        setError('Add your name so the host can see who ordered what.');
        return;
      }
      if (!user) writeStorage(GUEST_NAME_KEY, name.trim());
      const next = await addGroupItem(
        shareToken,
        user ? { dish_id: dishId, quantity: 1 } : { dish_id: dishId, quantity: 1, name: name.trim(), guest_key: guestKey },
        authToken,
      );
      setGroup(next);
    });

  const changeQty = (itemId: string, quantity: number) =>
    run(`qty-${itemId}`, async () => {
      const next = await updateGroupItem(shareToken, itemId, quantity, authToken, user ? null : guestKey);
      setGroup(next);
    });

  const pullIn = () =>
    run('import', async () => {
      if (!authToken) return;
      await importGroup(shareToken, authToken);
      onImported('Shared dishes are in your cart. Preview them with Genie before ordering.');
      onHome();
    });

  if (loading) {
    return (
      <div className="boot-screen">
        <Loader2 className="spin" />
        <p>Opening the shared order…</p>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="group-page">
        <header className="group-top">
          <button type="button" className="btn btn-ghost" onClick={onHome}>
            <ArrowLeft size={16} /> Back to Twiggy
          </button>
        </header>
        <div className="group-empty">
          <h1>Link not found</h1>
          <p>{error ?? 'Ask your friend for a fresh share link.'}</p>
        </div>
      </div>
    );
  }

  const closed = group.status !== 'open' || !group.restaurant.is_open;

  return (
    <div className="group-page">
      <header className="group-top">
        <button type="button" className="btn btn-ghost" onClick={onHome}>
          <ArrowLeft size={16} /> Twiggy
        </button>
        <span className="group-pill">
          <Users size={14} /> Group order
        </span>
      </header>

      <div className="group-layout">
        <section className="group-main">
          <p className="eyebrow">{group.restaurant.cuisine} · {group.restaurant.city}</p>
          <h1>{group.restaurant.name}</h1>
          <p className="group-lead">
            {group.host_name.split(' ')[0]} is paying. Dishes have to fit their {group.host_diet} diet
            {group.host_allergens.length > 0 ? ` and skip ${group.host_allergens.map(allergenLabel).join(', ')}` : ''}.
          </p>
          {error && <p className="group-error">{error}</p>}
          {closed && <p className="group-error">{group.status === 'expired' ? 'This link has expired.' : 'This restaurant is closed.'}</p>}

          {!user && (
            <label className="group-name">
              Your name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="What should the host call you?" maxLength={40} />
            </label>
          )}

          <input
            className="group-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the menu"
            aria-label="Search the menu"
          />

          <ul className="group-menu">
            {dishes.map((dish) => (
              <li key={dish.id}>
                <div>
                  <strong>{dish.name}</strong>
                  <span>
                    {formatINR(dish.price)} · {dish.veg_type}
                    {dish.allergens.length > 0 ? ` · ${dish.allergens.map(allergenLabel).join(', ')}` : ''}
                  </span>
                  {!dish.allowed_for_host && <em>{dish.blocked_reasons[0]}</em>}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={closed || !dish.allowed_for_host || busy !== null}
                  onClick={() => void addDish(dish.id)}
                >
                  {busy === `add-${dish.id}` ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Add
                </button>
              </li>
            ))}
          </ul>
        </section>

        <aside className="group-side">
          <h2>Everyone's picks</h2>
          {group.items.length === 0 ? (
            <p className="muted">No dishes yet.</p>
          ) : (
            <ul className="group-items">
              {group.items.map((item) => (
                <li key={item.id}>
                  <div>
                    <strong>{item.quantity} × {item.name}</strong>
                    <span>{item.added_by_name} · {formatINR(item.line_total)}</span>
                  </div>
                  {item.can_edit && !closed && (
                    <div className="qty-stepper">
                      <button type="button" aria-label="Decrease" disabled={busy !== null} onClick={() => void changeQty(item.id, item.quantity - 1)}>
                        <Minus size={14} />
                      </button>
                      <button type="button" aria-label="Increase" disabled={busy !== null} onClick={() => void changeQty(item.id, item.quantity + 1)}>
                        <Plus size={14} />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="summary-row total">
            <span>Shared total</span>
            <span>{formatINR(group.subtotal)}</span>
          </div>
          {group.is_host ? (
            <button type="button" className="btn btn-primary btn-block" disabled={closed || group.items.length === 0 || busy !== null} onClick={() => void pullIn()}>
              {busy === 'import' ? <Loader2 size={16} className="spin" /> : null} Add these to my cart
            </button>
          ) : (
            <p className="cart-note">{group.host_name.split(' ')[0]} will confirm and place the order from their Twiggy cart.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
