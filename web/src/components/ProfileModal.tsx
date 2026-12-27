import { Check, Loader2, MapPin, Save, ShieldCheck, User, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, updateMe } from '../api';
import { ALLERGENS, CITIES, type Diet, type UserProfile } from '../types';

interface ProfileModalProps {
  token: string;
  user: UserProfile;
  onClose: () => void;
  onSaved: (user: UserProfile) => void;
}

export function ProfileModal({ token, user, onClose, onSaved }: ProfileModalProps) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [budget, setBudget] = useState(user.budget != null ? String(user.budget) : '');
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [line, setLine] = useState(user.address.line);
  const [area, setArea] = useState(user.address.area);
  const [pincode, setPincode] = useState(user.address.pincode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const toggleAllergen = (id: string) => {
    setAllergens((prev) => (prev.includes(id) ? prev.filter((a) => a !== id) : [...prev, id]));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      setError('Name cannot be empty.');
      return;
    }
    let budgetValue: number | null = null;
    if (budget.trim() !== '') {
      const parsed = Number(budget);
      if (!Number.isFinite(parsed) || parsed < 0) {
        setError('Budget must be a positive number (or leave it blank).');
        return;
      }
      budgetValue = parsed;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await updateMe(token, {
        name: name.trim(),
        city,
        diet,
        budget: budgetValue,
        allergens,
        address: { line: line.trim(), area: area.trim(), pincode: pincode.trim() },
      });
      onSaved(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save your profile. Please try again.');
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title">
        <div className="modal-head">
          <div>
            <span className="eyebrow">
              <User size={13} /> Preferences
            </span>
            <h2 id="profile-modal-title">Your Twiggy profile</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={saving} aria-label="Close profile">
            <X size={19} />
          </button>
        </div>

        <form className="profile-form" onSubmit={handleSubmit}>
          <div className="modal-scroll">
            <section className="form-section">
              <h3>About you</h3>
              <label className="field">
                <span>Name</span>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
              </label>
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
              <label className="field">
                <span>Default budget (₹)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={50}
                  value={budget}
                  placeholder="e.g. 500"
                  onChange={(e) => setBudget(e.target.value)}
                />
                <small>Used as a soft preference for suggestions. Say “under ₹300” in chat for a hard cap.</small>
              </label>
            </section>

            <section className="form-section">
              <h3>
                <ShieldCheck size={15} /> Allergens <span className="section-hint">enforced in code</span>
              </h3>
              <p className="section-copy">
                Genie never adds a dish containing these — in chat, in the cart panel, or from any MCP assistant.
              </p>
              <div className="allergen-grid">
                {ALLERGENS.map((allergen) => {
                  const active = allergens.includes(allergen.id);
                  return (
                    <button
                      key={allergen.id}
                      type="button"
                      className={`allergen-chip ${active ? 'active' : ''}`}
                      aria-pressed={active}
                      onClick={() => toggleAllergen(allergen.id)}
                    >
                      <span className="allergen-box">{active && <Check size={12} strokeWidth={3} />}</span>
                      {allergen.label}
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="form-section">
              <h3>
                <MapPin size={15} /> Delivery address
              </h3>
              <label className="field">
                <span>Flat, building, street</span>
                <input
                  type="text"
                  value={line}
                  placeholder="42, 3rd Cross, Indiranagar"
                  onChange={(e) => setLine(e.target.value)}
                />
              </label>
              <div className="field-row">
                <label className="field">
                  <span>Area</span>
                  <input type="text" value={area} placeholder="Indiranagar" onChange={(e) => setArea(e.target.value)} />
                </label>
                <label className="field field-narrow">
                  <span>Pincode</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={pincode}
                    placeholder="560038"
                    maxLength={10}
                    onChange={(e) => setPincode(e.target.value)}
                  />
                </label>
              </div>
              <p className="section-copy">Distance-based delivery ETA uses your city centre and the restaurant’s location.</p>
            </section>

            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
          </div>

          <div className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
              Save changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
