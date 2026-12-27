import crypto from 'node:crypto';
import { allRows, getRow, runSql, type Db } from './db';
import { AppError } from './errors';
import type { ConversationRow, MessageRow, ToolTrace } from './types';

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  preview: string;
}

export interface MessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_calls: ToolTrace[];
  meta: Record<string, unknown>;
  created_at: string;
}

export interface ConversationView {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: MessageView[];
  state: Record<string, unknown>;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mapMessage(row: MessageRow): MessageView {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    tool_calls: parseJson<ToolTrace[]>(row.tool_calls_json, []),
    meta: parseJson<Record<string, unknown>>(row.meta_json, {}),
    created_at: row.created_at,
  };
}

export function createConversation(db: Db, userId: string, title = 'New chat'): ConversationView {
  const id = `conv_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  runSql(
    db,
    'INSERT INTO conversations (id, user_id, title, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    userId,
    title.slice(0, 80) || 'New chat',
    '{}',
    now,
    now,
  );
  return { id, title, created_at: now, updated_at: now, messages: [], state: {} };
}

export function listConversations(db: Db, userId: string): ConversationSummary[] {
  const rows = allRows<ConversationRow & { message_count: number }>(
    db,
    `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c WHERE c.user_id = ? ORDER BY c.updated_at DESC LIMIT 50`,
    userId,
  );
  return rows.map((row) => {
    const last = getRow<MessageRow>(
      db,
      "SELECT * FROM messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      row.id,
    );
    return {
      id: row.id,
      title: row.title,
      created_at: row.created_at,
      updated_at: row.updated_at,
      message_count: Number(row.message_count ?? 0),
      preview: last ? last.content.replace(/[#*_`>\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : '',
    };
  });
}

export function getConversation(db: Db, userId: string, conversationId: string): ConversationView {
  const conv = getRow<ConversationRow>(db, 'SELECT * FROM conversations WHERE id = ? AND user_id = ?', conversationId, userId);
  if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found.', 404);
  const messages = allRows<MessageRow>(
    db,
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC',
    conversationId,
  );
  return {
    id: conv.id,
    title: conv.title,
    created_at: conv.created_at,
    updated_at: conv.updated_at,
    messages: messages.map(mapMessage),
    state: parseJson<Record<string, unknown>>(conv.state_json, {}),
  };
}

export function getConversationState<T extends Record<string, unknown>>(db: Db, conversationId: string): T {
  const row = getRow<{ state_json: string }>(db, 'SELECT state_json FROM conversations WHERE id = ?', conversationId);
  return parseJson<T>(row?.state_json, {} as T);
}

export function saveConversationState(db: Db, conversationId: string, state: Record<string, unknown>): void {
  runSql(
    db,
    'UPDATE conversations SET state_json = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(state),
    new Date().toISOString(),
    conversationId,
  );
}

export function renameConversation(db: Db, userId: string, conversationId: string, title: string): void {
  const clean = title.trim().slice(0, 80);
  if (!clean) return;
  runSql(db, 'UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?', clean, new Date().toISOString(), conversationId, userId);
}

export function appendMessage(
  db: Db,
  conversationId: string,
  role: 'user' | 'assistant',
  content: string,
  toolCalls: ToolTrace[] = [],
  meta: Record<string, unknown> = {},
): MessageView {
  const id = `msg_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  runSql(
    db,
    'INSERT INTO messages (id, conversation_id, role, content, tool_calls_json, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    conversationId,
    role,
    content,
    JSON.stringify(toolCalls),
    JSON.stringify(meta),
    now,
  );
  runSql(db, 'UPDATE conversations SET updated_at = ? WHERE id = ?', now, conversationId);
  return { id, role, content, tool_calls: toolCalls, meta, created_at: now };
}

export function deleteConversation(db: Db, userId: string, conversationId: string): boolean {
  const conv = getRow<{ id: string }>(db, 'SELECT id FROM conversations WHERE id = ? AND user_id = ?', conversationId, userId);
  if (!conv) return false;
  runSql(db, 'DELETE FROM conversations WHERE id = ? AND user_id = ?', conversationId, userId);
  return true;
}
