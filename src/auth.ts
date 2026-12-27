import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  ALLERGEN_LABELS,
  CITY_CENTERS,
  normalizeAllergen,
  normalizeCity,
  normalizeDiet,
  type Allergen,
  type City,
  type Diet,
} from './constants';
import { getRow, runSql, type Db } from './db';
import { AppError } from './errors';
import type { ProfileRow, PublicProfile, UserRow } from './types';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function signToken(userId: string, secret: string, expiresIn: string): string {
  return jwt.sign({ sub: userId, typ: 'twiggy_user' }, secret, { expiresIn: expiresIn as jwt.SignOptions['expiresIn'] });
}

export function verifyToken(token: string, secret: string): string | null {
  try {
    const payload = jwt.verify(token, secret);
    if (typeof payload === 'string' || typeof payload.sub !== 'string') return null;
    return payload.sub;
  } catch {
    return null;
  }
}

export function normalizeEmail(email: unknown): string {
  if (typeof email !== 'string') throw new AppError('VALIDATION_ERROR', 'Email is required.');
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new AppError('VALIDATION_ERROR', 'Enter a valid email address.');
  return normalized;
}

export function sanitizeAllergens(input: unknown): Allergen[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new AppError('VALIDATION_ERROR', 'allergens must be an array.');
  const out = new Set<Allergen>();
  for (const item of input) {
    const normalized = normalizeAllergen(item);
    if (!normalized) throw new AppError('VALIDATION_ERROR', `Unknown allergen: ${String(item)}`);
    out.add(normalized);
  }
  return [...out];
}

export function mapProfile(row: UserRow, profile: ProfileRow): PublicProfile {
  const allergens = JSON.parse(profile.allergens) as Allergen[];
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: profile.diet,
    allergens,
    city: profile.city,
    address: {
      line: profile.address_line,
      area: profile.area,
      city: profile.city,
      pincode: profile.pincode,
      lat: profile.lat,
      lng: profile.lng,
    },
    budget: profile.budget,
    created_at: row.created_at,
  };
}

export function getPublicProfile(db: Db, userId: string): PublicProfile {
  const user = getRow<UserRow>(db, 'SELECT * FROM users WHERE id = ?', userId);
  const profile = getRow<ProfileRow>(db, 'SELECT * FROM profiles WHERE user_id = ?', userId);
  if (!user || !profile) throw new AppError('NOT_FOUND', 'User not found.', 404);
  return mapProfile(user, profile);
}

export interface CreateUserInput {
  email: string;
  password?: string;
  name?: string;
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  budget?: number | null;
  address?: { line?: string; area?: string; pincode?: string; lat?: number; lng?: number };
  isEval?: boolean;
}

export function createUser(db: Db, input: CreateUserInput): PublicProfile {
  const email = normalizeEmail(input.email);
  const existing = getRow<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', email);
  if (existing) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.', 409);

  const diet: Diet = normalizeDiet(input.diet ?? 'nonveg') ?? (() => {
    throw new AppError('VALIDATION_ERROR', 'diet must be one of veg, jain, eggetarian, nonveg.');
  })();
  const allergens = sanitizeAllergens(input.allergens ?? []);
  const city: City = normalizeCity(input.city ?? 'Bengaluru') ?? (() => {
    throw new AppError('VALIDATION_ERROR', 'city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.');
  })();
  const center = CITY_CENTERS[city];
  const lat = typeof input.address?.lat === 'number' && Number.isFinite(input.address.lat) ? input.address.lat : center.lat;
  const lng = typeof input.address?.lng === 'number' && Number.isFinite(input.address.lng) ? input.address.lng : center.lng;
  let budget: number | null = input.budget ?? 500;
  if (budget != null) {
    budget = Number(budget);
    if (!Number.isFinite(budget) || budget < 0) throw new AppError('VALIDATION_ERROR', 'budget must be a positive number.');
  }
  const name = (input.name ?? '').trim() || (input.isEval ? 'Eval User' : email.split('@')[0]);
  const password = input.password ?? crypto.randomBytes(24).toString('base64url');
  if (password.length < 8) throw new AppError('VALIDATION_ERROR', 'Password must be at least 8 characters.');

  const id = `usr_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    runSql(
      db,
      'INSERT INTO users (id, email, password_hash, name, is_eval, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      email,
      hashPassword(password),
      name,
      input.isEval ? 1 : 0,
      now,
    );
    runSql(
      db,
      `INSERT INTO profiles (user_id, diet, allergens, city, address_line, area, pincode, lat, lng, budget, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      diet,
      JSON.stringify(allergens),
      city,
      input.address?.line?.trim() ?? '',
      input.address?.area?.trim() ?? '',
      input.address?.pincode?.trim() ?? '',
      lat,
      lng,
      budget,
      now,
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return getPublicProfile(db, id);
}

export function authenticate(db: Db, emailInput: unknown, passwordInput: unknown): PublicProfile {
  const email = normalizeEmail(emailInput);
  const password = typeof passwordInput === 'string' ? passwordInput : '';
  const user = getRow<UserRow>(db, 'SELECT * FROM users WHERE email = ?', email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password.', 401);
  }
  return getPublicProfile(db, user.id);
}

export interface UpdateProfileInput {
  name?: unknown;
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  budget?: unknown;
  address?: { line?: unknown; area?: unknown; pincode?: unknown; lat?: unknown; lng?: unknown };
}

export function updateProfile(db: Db, userId: string, input: UpdateProfileInput): PublicProfile {
  const current = getPublicProfile(db, userId);
  const name = input.name !== undefined ? String(input.name).trim() : current.name;
  if (name.length < 1 || name.length > 80) throw new AppError('VALIDATION_ERROR', 'Name must be 1–80 characters.');
  const diet = input.diet !== undefined ? normalizeDiet(input.diet) : current.diet;
  if (!diet) throw new AppError('VALIDATION_ERROR', 'diet must be one of veg, jain, eggetarian, nonveg.');
  const allergens = input.allergens !== undefined ? sanitizeAllergens(input.allergens) : current.allergens;
  const city = input.city !== undefined ? normalizeCity(input.city) : current.city;
  if (!city) throw new AppError('VALIDATION_ERROR', 'Unknown city.');
  let budget = current.budget;
  if (input.budget !== undefined) {
    if (input.budget === null || input.budget === '') budget = null;
    else {
      budget = Number(input.budget);
      if (!Number.isFinite(budget) || budget < 0) throw new AppError('VALIDATION_ERROR', 'budget must be a positive number.');
    }
  }
  const addr = input.address ?? {};
  const line = addr.line !== undefined ? String(addr.line).trim() : current.address.line;
  const area = addr.area !== undefined ? String(addr.area).trim() : current.address.area;
  const pincode = addr.pincode !== undefined ? String(addr.pincode).trim() : current.address.pincode;
  const center = CITY_CENTERS[city];
  const cityChanged = city !== current.city;
  const lat = typeof addr.lat === 'number' && Number.isFinite(addr.lat) ? addr.lat : cityChanged ? center.lat : current.address.lat;
  const lng = typeof addr.lng === 'number' && Number.isFinite(addr.lng) ? addr.lng : cityChanged ? center.lng : current.address.lng;

  runSql(
    db,
    `UPDATE users SET name = ? WHERE id = ?`,
    name,
    userId,
  );
  runSql(
    db,
    `UPDATE profiles SET diet = ?, allergens = ?, city = ?, address_line = ?, area = ?, pincode = ?, lat = ?, lng = ?, budget = ?, updated_at = ? WHERE user_id = ?`,
    diet,
    JSON.stringify(allergens),
    city,
    line,
    area,
    pincode,
    lat,
    lng,
    budget,
    new Date().toISOString(),
    userId,
  );
  return getPublicProfile(db, userId);
}

export function allergenLabel(allergen: string): string {
  return ALLERGEN_LABELS[allergen as Allergen] ?? allergen;
}
