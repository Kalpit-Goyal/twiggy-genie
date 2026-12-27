import { LogOut, MessageSquare, Plus, Settings2, Trash2, X } from 'lucide-react';
import { DIET_LABELS, timeAgo, type ConversationSummary, type UserProfile } from '../types';

interface SidebarProps {
  user: UserProfile;
  conversations: ConversationSummary[];
  activeId: string | null;
  open: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onOpenProfile: () => void;
  onLogout: () => void;
  onClose: () => void;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'G';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function Sidebar({
  user,
  conversations,
  activeId,
  open,
  busy,
  onSelect,
  onNew,
  onDelete,
  onOpenProfile,
  onLogout,
  onClose,
}: SidebarProps) {
  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Conversations and profile">
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark">G</span>
          <div className="brand-text">
            <span className="brand-name">Twiggy Genie</span>
            <span className="brand-sub">food, sorted</span>
          </div>
        </div>
        <button type="button" className="icon-btn sidebar-close" onClick={onClose} aria-label="Close menu">
          <X size={18} />
        </button>
      </div>

      <button type="button" className="btn btn-new-chat" onClick={onNew} disabled={busy}>
        <Plus size={17} />
        New chat
        <span className="kbd-hint">⌘K</span>
      </button>

      <div className="sidebar-section-head">
        <span>Recent chats</span>
        <span className="count-pill">{conversations.length}</span>
      </div>

      <div className="conv-list">
        {conversations.length === 0 && (
          <div className="conv-empty">
            <MessageSquare size={20} />
            <p>No chats yet. Ask Genie for something delicious.</p>
          </div>
        )}
        {conversations.map((conv) => {
          const active = conv.id === activeId;
          return (
            <div key={conv.id} className={`conv-item ${active ? 'active' : ''}`}>
              <button
                type="button"
                className="conv-main"
                onClick={() => onSelect(conv.id)}
                disabled={busy && !active}
                title={conv.title}
              >
                <span className="conv-title">{conv.title || 'New chat'}</span>
                <span className="conv-preview">{conv.preview || 'No replies yet'}</span>
                <span className="conv-meta">
                  {timeAgo(conv.updated_at)} ago · {conv.message_count} msg{conv.message_count === 1 ? '' : 's'}
                </span>
              </button>
              <button
                type="button"
                className="conv-delete"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(conv.id);
                }}
                disabled={busy}
                aria-label={`Delete conversation ${conv.title}`}
                title="Delete chat"
              >
                <Trash2 size={14} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <button type="button" className="profile-card" onClick={onOpenProfile}>
          <span className="avatar">{initials(user.name)}</span>
          <span className="profile-card-text">
            <span className="profile-card-name">{user.name}</span>
            <span className="profile-card-meta">
              {DIET_LABELS[user.diet] ?? user.diet} · {user.city}
              {user.allergens.length > 0 ? ` · ${user.allergens.length} allergen${user.allergens.length === 1 ? '' : 's'}` : ''}
            </span>
          </span>
          <Settings2 size={16} className="profile-card-gear" />
        </button>
        <button type="button" className="icon-btn logout-btn" onClick={onLogout} aria-label="Sign out" title="Sign out">
          <LogOut size={17} />
        </button>
      </div>
    </aside>
  );
}
