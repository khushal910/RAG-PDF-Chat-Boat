import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { preloadConversation } from "../utils/chatCache.js";
import ProfileModal from "./ProfileModal.jsx";

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatRelativeDate = (isoString) => {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";

  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);

  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24 && date.getDate() === now.getDate()) {
    return `${diffHours}h ago`;
  }

  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const stripMarkdown = (text) => {
  if (!text) return "";
  return String(text)
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/(\*\*|__|\*|_)/g, "")
    .replace(/\s+/g, " ")
    .trim();
};

const getDateBucket = (isoString) => {
  if (!isoString) return "Older";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "Older";

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const startOfDate = new Date(date);
  startOfDate.setHours(0, 0, 0, 0);

  const diffDays = Math.round((startOfToday - startOfDate) / 86400000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays <= 7) return "Previous 7 days";
  return "Older";
};

const getInitials = (name, email) => {
  const source = (name || email || "U").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
};

const BUCKET_ORDER = ["Today", "Yesterday", "Previous 7 days", "Older"];

const HistorySidebar = ({
  chats = [],
  activeChatId = "",
  isLoading = false,
  error = "",
  deletingId = "",
  renamingId = "",
  isOpenMobile = false,
  isCollapsed = false,
  onCloseMobile,
  onToggleCollapse,
  onRetry,
  onRequestDelete,
  onRename,
}) => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [searchQuery, setSearchQuery] = useState("");
  const [editingId, setEditingId] = useState("");
  const [editingValue, setEditingValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const hoverTimersRef = useRef(new Map());

  const scheduleHoverPreload = (chatId) => {
    if (!chatId || chatId === activeChatId) return;
    const timers = hoverTimersRef.current;
    if (timers.has(chatId)) return;
    const id = window.setTimeout(() => {
      timers.delete(chatId);
      preloadConversation(chatId);
    }, 60);
    timers.set(chatId, id);
  };

  const cancelHoverPreload = (chatId) => {
    const timers = hoverTimersRef.current;
    const id = timers.get(chatId);
    if (id !== undefined) {
      window.clearTimeout(id);
      timers.delete(chatId);
    }
  };

  useEffect(() => {
    const timers = hoverTimersRef.current;
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
    };
  }, []);

  const filteredChats = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter((chat) => {
      const titleMatch = (chat.title || "").toLowerCase().includes(q);
      const previewMatch = (chat.last_message || "").toLowerCase().includes(q);
      const pdfMatch = Array.isArray(chat.pdf_names)
        ? chat.pdf_names.some((name) => (name || "").toLowerCase().includes(q))
        : false;
      return titleMatch || previewMatch || pdfMatch;
    });
  }, [chats, searchQuery]);

  const groupedChats = useMemo(() => {
    const buckets = new Map();
    for (const label of BUCKET_ORDER) {
      buckets.set(label, []);
    }
    for (const chat of filteredChats) {
      const bucket = getDateBucket(chat.last_message_at || chat.updated_at || chat.created_at);
      buckets.get(bucket).push(chat);
    }
    return BUCKET_ORDER.map((label) => ({
      label,
      items: buckets.get(label),
    })).filter((group) => group.items.length > 0);
  }, [filteredChats]);

  const handleSelectChat = (chatId) => {
    if (editingId) return;
    navigate(`/chat/${chatId}`);
    if (onCloseMobile) onCloseMobile();
  };

  const handleNewChat = () => {
    navigate("/get-pdf");
    if (onCloseMobile) onCloseMobile();
  };

  const startRename = (chat, event) => {
    event.stopPropagation();
    setEditingId(chat.chat_id);
    setEditingValue(chat.title || "");
    setRenameError("");
  };

  const cancelRename = (event) => {
    if (event) event.stopPropagation();
    setEditingId("");
    setEditingValue("");
    setRenameError("");
  };

  const submitRename = async (chat, event) => {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    const cleanName = editingValue.trim();
    if (!cleanName) {
      setRenameError("Title cannot be empty.");
      return;
    }
    if (cleanName === chat.title) {
      cancelRename();
      return;
    }
    if (!onRename) {
      cancelRename();
      return;
    }
    const result = await onRename(chat.chat_id, cleanName);
    if (result?.ok) {
      cancelRename();
    } else {
      setRenameError(result?.error || "Could not rename chat.");
    }
  };

  const handleSignOut = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <>
      {isOpenMobile && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={`history-sidebar ${isOpenMobile ? "mobile-open" : ""} ${isCollapsed ? "collapsed" : ""}`}
        aria-label="Chat history"
      >
        <div className="sidebar-brand-row">
          <button
            type="button"
            className="sidebar-brand"
            onClick={() => navigate("/")}
            title="Go to Home"
          >
            <span className="brand-mark small" aria-hidden="true">AI</span>
            <span className="sidebar-brand-text">
              <strong>RAG PDF Chat</strong>
              <small>{chats.length} {chats.length === 1 ? "chat" : "chats"}</small>
            </span>
          </button>

          <div className="sidebar-header-icons">
            {onToggleCollapse && (
              <button
                type="button"
                className="icon-button desktop-only"
                onClick={onToggleCollapse}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                  <polyline points="15 15 12 12 15 9" />
                </svg>
              </button>
            )}
            {onCloseMobile && (
              <button
                type="button"
                className="icon-button mobile-only"
                onClick={onCloseMobile}
                aria-label="Close history"
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
          </div>
        </div>

        <button type="button" className="new-chat-cta" onClick={handleNewChat}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          New Chat / Upload PDFs
        </button>

        <div className="history-search-wrap">
          <svg className="history-search-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="search"
            className="history-search-input"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search chats or PDFs..."
            aria-label="Search chat history"
          />
          {searchQuery && (
            <button
              type="button"
              className="history-search-clear"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
            >
              ×
            </button>
          )}
        </div>

        <div className="history-list">
          {isLoading && chats.length === 0 && (
            <div className="history-skeletons" aria-label="Loading history">
              {[0, 1, 2, 3].map((row) => (
                <div className="history-skeleton" key={row}>
                  <span className="skeleton-icon" />
                  <span className="skeleton-lines">
                    <span className="skeleton-line" />
                    <span className="skeleton-line short" />
                  </span>
                </div>
              ))}
            </div>
          )}

          {!isLoading && error && chats.length === 0 && (
            <div className="history-error-card" role="alert">
              <p>{error}</p>
              {onRetry && (
                <button type="button" className="retry-button" onClick={onRetry}>
                  Retry
                </button>
              )}
            </div>
          )}

          {!isLoading && !error && chats.length === 0 && (
            <div className="history-empty-card">
              <div className="empty-icon-circle" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                </svg>
              </div>
              <strong>No chats yet</strong>
              <span>Upload one or more PDFs to start your first conversation.</span>
            </div>
          )}

          {!isLoading && chats.length > 0 && filteredChats.length === 0 && (
            <div className="history-empty-card compact">
              <strong>No matches found</strong>
              <span>Try a different keyword or clear the search.</span>
            </div>
          )}

          {groupedChats.map((group) => (
            <section className="history-group" key={group.label}>
              <h3 className="history-group-label">{group.label}</h3>

              {group.items.map((chat) => {
                const isActive = chat.chat_id === activeChatId;
                const isEditing = editingId === chat.chat_id;
                const isRenaming = renamingId === chat.chat_id;
                const relDate = formatRelativeDate(
                  chat.last_message_at || chat.updated_at || chat.created_at,
                );
                const metaParts = [];
                const pdfCount = chat.pdf_count || 0;
                if (pdfCount > 0) {
                  metaParts.push(`${pdfCount} ${pdfCount === 1 ? "PDF" : "PDFs"}`);
                }
                if (chat.page_count) {
                  metaParts.push(`${chat.page_count}p`);
                }
                const sizeText = formatBytes(chat.size_bytes);
                if (sizeText && pdfCount <= 1) {
                  metaParts.push(sizeText);
                }
                if (chat.message_count > 0) {
                  metaParts.push(
                    `${chat.message_count} ${chat.message_count === 1 ? "msg" : "msgs"}`,
                  );
                }
                if (relDate) {
                  metaParts.push(relDate);
                }

                return (
                  <div
                    key={chat.chat_id}
                    role="button"
                    tabIndex={isEditing ? -1 : 0}
                    className={`history-item ${isActive ? "active" : ""} ${isEditing ? "editing" : ""}`}
                    onMouseEnter={() => scheduleHoverPreload(chat.chat_id)}
                    onMouseLeave={() => cancelHoverPreload(chat.chat_id)}
                    onFocus={() => scheduleHoverPreload(chat.chat_id)}
                    onTouchStart={() => preloadConversation(chat.chat_id)}
                    onClick={() => handleSelectChat(chat.chat_id)}
                    onKeyDown={(event) => {
                      if (!isEditing && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                        handleSelectChat(chat.chat_id);
                      }
                    }}
                  >
                    <span className="history-item-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                        <line x1="8" y1="13" x2="16" y2="13" />
                        <line x1="8" y1="17" x2="13" y2="17" />
                      </svg>
                    </span>

                    {isEditing ? (
                      <form
                        className="history-rename-form"
                        onSubmit={(event) => submitRename(chat, event)}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <input
                          type="text"
                          value={editingValue}
                          maxLength={160}
                          autoFocus
                          disabled={isRenaming}
                          onChange={(event) => {
                            setEditingValue(event.target.value);
                            if (renameError) setRenameError("");
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              cancelRename(event);
                            }
                          }}
                          aria-label="Rename chat"
                        />
                        {renameError && <small className="rename-error">{renameError}</small>}
                        <div className="history-rename-actions">
                          <button type="submit" className="mini-action save" disabled={isRenaming}>
                            {isRenaming ? "Saving..." : "Save"}
                          </button>
                          <button type="button" className="mini-action" onClick={cancelRename} disabled={isRenaming}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="history-item-copy">
                          <div className="history-title-row">
                            <strong title={chat.title}>{chat.title}</strong>
                            {pdfCount > 1 && (
                              <span className="history-pdf-count-pill">{pdfCount}</span>
                            )}
                          </div>
                          {chat.last_message ? (
                            <p
                              className="history-item-preview"
                              title={stripMarkdown(chat.last_message)}
                            >
                              {chat.last_message_role === "user" ? "You: " : ""}
                              {stripMarkdown(chat.last_message)}
                            </p>
                          ) : (
                            <p className="history-item-preview muted">
                              {pdfCount === 0
                                ? "No PDFs attached"
                                : pdfCount > 1
                                  ? `${pdfCount} PDFs attached`
                                  : "No messages yet"}
                            </p>
                          )}
                          {metaParts.length > 0 && (
                            <span className="history-item-meta">{metaParts.join(" · ")}</span>
                          )}
                        </div>

                        <div className="history-item-actions">
                          {onRename && (
                            <button
                              type="button"
                              className="history-action-button"
                              aria-label={`Rename ${chat.title}`}
                              title="Rename chat"
                              onClick={(event) => startRename(chat, event)}
                            >
                              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M12 20h9" />
                                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                              </svg>
                            </button>
                          )}
                          {onRequestDelete && (
                            <button
                              type="button"
                              className="history-action-button delete"
                              aria-label={`Delete ${chat.title}`}
                              title="Delete chat"
                              disabled={deletingId === chat.chat_id}
                              onClick={(event) => {
                                event.stopPropagation();
                                onRequestDelete(chat);
                              }}
                            >
                              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                <path d="M10 11v6" />
                                <path d="M14 11v6" />
                                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                              </svg>
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>

        <div className="sidebar-account">
          <button
            type="button"
            className="sidebar-account-row clickable"
            onClick={() => setIsProfileOpen(true)}
            title="Open profile settings"
          >
            <span className="account-avatar" aria-hidden="true">
              {getInitials(user?.name, user?.email)}
            </span>
            <div className="sidebar-account-info">
              <strong title={user?.name}>{user?.name || "Account"}</strong>
              <span title={user?.email}>{user?.email}</span>
            </div>
            <svg
              className="sidebar-account-edit-icon"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
          </button>
          <button
            type="button"
            className="sidebar-signout-button"
            onClick={handleSignOut}
            disabled={isSigningOut}
          >
            <svg
              viewBox="0 0 24 24"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            {isSigningOut ? "Signing out..." : "Sign out"}
          </button>
        </div>
      </aside>

      {isProfileOpen && (
        <ProfileModal
          onClose={() => setIsProfileOpen(false)}
          onSignedOut={() => navigate("/login", { replace: true })}
        />
      )}
    </>
  );
};

export default HistorySidebar;
