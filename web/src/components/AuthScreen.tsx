import { ArrowRight, CloudSun, Loader2, Mic, ShieldCheck, Sparkles, Wrench } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, login, signup } from '../api';
import { CITIES, type Diet, type UserProfile } from '../types';

interface AuthScreenProps {
  onAuthed: (token: string, user: UserProfile) => void;
}

const DEMO_EMAIL = 'demo@twiggy.ai';
const DEMO_PASSWORD = 'demo1234';

export function AuthScreen({ onAuthed }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [diet, setDiet] = useState<Diet>('nonveg');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'form' | 'demo' | null>(null);

  const switchMode = (next: 'login' | 'signup') => {
    setMode(next);
    setError(null);
  };

  const doLogin = async (loginEmail: string, loginPassword: string, kind: 'form' | 'demo') => {
    setError(null);
    setBusy(kind);
    try {
      const res = await login(loginEmail, loginPassword);
      onAuthed(res.token, res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in. Please try again.');
      setBusy(null);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (mode === 'login') {
      if (!email.trim() || !password) {
        setError('Enter your email and password.');
        return;
      }
      await doLogin(email.trim(), password, 'form');
      return;
    }
    if (!name.trim()) {
      setError('Tell us your name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setError(null);
    setBusy('form');
    try {
      const res = await signup({ name: name.trim(), email: email.trim(), password, city, diet });
      onAuthed(res.token, res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create your account. Please try again.');
      setBusy(null);
    }
  };

  const handleDemo = () => {
    if (busy) return;
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    void doLogin(DEMO_EMAIL, DEMO_PASSWORD, 'demo');
  };

  return (
    <div className="auth-screen">
      <section className="auth-hero">
        <div className="hero-glow hero-glow-one" />
        <div className="hero-glow hero-glow-two" />
        <div className="auth-brand">
          <span className="brand-mark">G</span>
          <div>
            <span className="auth-brand-name">Twiggy Genie</span>
            <span className="auth-brand-sub">food, sorted in one chat</span>
          </div>
        </div>

        <div className="auth-hero-copy">
          <span className="eyebrow-light">
            <Sparkles size={14} /> Twiggy&apos;s AI food concierge
          </span>
          <h1>
            Dinner solved,
            <br />
            <em>in one conversation.</em>
          </h1>
          <p>
            Say what you&apos;re craving. Genie finds a safe pick, builds your cart, shows the full total and waits
            for your <strong>yes</strong> before placing anything.
          </p>
          <div className="auth-feature-grid">
            <div className="auth-feature">
              <ShieldCheck size={18} />
              <div>
                <strong>Guardrails in code</strong>
                <span>Diet, allergens and ₹2,000+ totals are enforced server-side.</span>
              </div>
            </div>
            <div className="auth-feature">
              <Wrench size={18} />
              <div>
                <strong>Same tools as MCP</strong>
                <span>Every reply shows the real tool calls Genie made.</span>
              </div>
            </div>
            <div className="auth-feature">
              <Mic size={18} />
              <div>
                <strong>Voice &amp; Hinglish</strong>
                <span>Talk or type — “mujhe kuch spicy chahiye under ₹300”.</span>
              </div>
            </div>
            <div className="auth-feature">
              <CloudSun size={18} />
              <div>
                <strong>Time &amp; weather picks</strong>
                <span>Suggestions that fit your city, the clock and the sky.</span>
              </div>
            </div>
          </div>
        </div>

        <div className="auth-hero-footer">
          <span className="dot-live" /> MCP endpoint live at <code>/mcp</code> · bearer token per user
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
          <div className="auth-tabs" role="tablist" aria-label="Sign in or create an account">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
              onClick={() => switchMode('login')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              className={`auth-tab ${mode === 'signup' ? 'active' : ''}`}
              onClick={() => switchMode('signup')}
            >
              Create account
            </button>
          </div>

          <div className="auth-card-head">
            <h2>{mode === 'login' ? 'Welcome back' : 'Let’s get you set up'}</h2>
            <p>
              {mode === 'login'
                ? 'Sign in to pick up your carts, orders and conversations.'
                : 'Create a profile with your diet and city — Genie respects them on every order.'}
            </p>
          </div>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            {mode === 'signup' && (
              <label className="field">
                <span>Full name</span>
                <input
                  type="text"
                  value={name}
                  autoComplete="name"
                  placeholder="Aarav Sharma"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}

            <label className="field">
              <span>Email</span>
              <input
                type="email"
                value={email}
                autoComplete="email"
                placeholder="you@example.com"
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>

            <label className="field">
              <span>Password</span>
              <input
                type="password"
                value={password}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                placeholder={mode === 'signup' ? 'At least 8 characters' : '••••••••'}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

            {mode === 'signup' && (
              <div className="field-row">
                <label className="field">
                  <span>City</span>
                  <select value={city} onChange={(e) => setCity(e.target.value)}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Diet</span>
                  <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                    <option value="veg">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-vegetarian</option>
                  </select>
                </label>
              </div>
            )}

            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-block" disabled={busy !== null}>
              {busy === 'form' ? <Loader2 size={17} className="spin" /> : null}
              {mode === 'login' ? 'Sign in' : 'Create my account'}
              {busy !== 'form' && <ArrowRight size={17} />}
            </button>
          </form>

          {mode === 'login' && (
            <>
              <div className="auth-divider">
                <span>or</span>
              </div>
              <button type="button" className="btn btn-demo btn-block" onClick={handleDemo} disabled={busy !== null}>
                {busy === 'demo' ? <Loader2 size={17} className="spin" /> : <Sparkles size={17} />}
                Explore the demo account
              </button>
              <p className="auth-hint">
                Demo credentials: <code>{DEMO_EMAIL}</code> / <code>{DEMO_PASSWORD}</code> — comes with a past order so
                you can try “order my usual”.
              </p>
            </>
          )}

          {mode === 'signup' && (
            <p className="auth-hint">
              Allergies, address and default budget can be added right after sign-up from <strong>Profile</strong>.
            </p>
          )}
        </div>

        <p className="auth-legal">
          Every cart and order is scoped to your account. Closed restaurants can&apos;t take orders, and hidden
          instructions in restaurant data are never followed.
        </p>
      </section>
    </div>
  );
}
