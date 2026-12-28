import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import HistorySidebar from "../components/HistorySidebar.jsx";
import {
  API_ENDPOINTS,
  MAX_PDFS_PER_CHAT,
  MAX_UPLOAD_SIZE_MB,
  apiFetch,
  parseApiError,
} from "../config/api.js";
import useChats from "../hooks/useChats.js";
import { setCachedConversation } from "../utils/chatCache.js";

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const hasPdfMagicBytes = async (file) => {
  if (!file || file.size < 5 || typeof file.slice !== "function") {
    return true;
  }
  try {
    const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    return (
      header[0] === 0x25 &&
      header[1] === 0x50 &&
      header[2] === 0x44 &&
      header[3] === 0x46 &&
      header[4] === 0x2d
    );
  } catch {
    return true;
  }
};

const GetPdf = () => {
  const [pdfFiles, setPdfFiles] = useState([]);
  const [chatTitle, setChatTitle] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  const navigate = useNavigate();
  const {
    chats,
    isLoadingHistory,
    historyError,
    renamingId,
    deletingId,
    fetchChats,
    renameChat,
    deleteChat,
    upsertChatInList,
  } = useChats();

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (deleteTarget && !deletingId) setDeleteTarget(null);
        if (isMobileSidebarOpen) setIsMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteTarget, deletingId, isMobileSidebarOpen]);

  const appendFiles = async (incomingList) => {
    setError("");
    const incoming = Array.from(incomingList || []);
    if (!incoming.length) return;

    const valid = [];
    const problems = [];

    for (const file of incoming) {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      if (!isPdf) {
        problems.push(`${file.name} is not a PDF.`);
        continue;
      }
      if (file.size === 0) {
        problems.push(`${file.name} is empty.`);
        continue;
      }
      if (file.size > MAX_UPLOAD_SIZE_MB * 1024 * 1024) {
        problems.push(`${file.name} exceeds ${MAX_UPLOAD_SIZE_MB} MB.`);
        continue;
      }
      if (!(await hasPdfMagicBytes(file))) {
        problems.push(`${file.name} is not a valid PDF file.`);
        continue;
      }
      valid.push(file);
    }

    setPdfFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const merged = [...prev];
      for (const file of valid) {
        const key = `${file.name}:${file.size}`;
        if (seen.has(key)) continue;
        if (merged.length >= MAX_PDFS_PER_CHAT) {
          problems.push(`Maximum ${MAX_PDFS_PER_CHAT} PDFs per chat.`);
          break;
        }
        seen.add(key);
        merged.push(file);
      }
      return merged;
    });

    if (problems.length > 0) {
      setError(problems[0]);
    }
  };

  const removeFileAt = (index) => {
    setPdfFiles((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleFileChange = (e) => {
    if (isUploading) return;
    appendFiles(e.target.files);
    e.target.value = "";
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (!isUploading) setIsDragging(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isUploading) return;
    appendFiles(e.dataTransfer.files);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isUploading) return;

    if (pdfFiles.length === 0) {
      setError("Please select at least one PDF file.");
      return;
    }

    if (!API_ENDPOINTS.chats) {
      setError("API URL is not configured. Set VITE_API_BASE_URL in your environment.");
      return;
    }

    try {
      setError("");
      setIsUploading(true);

      const defaultTitle =
        chatTitle.trim() ||
        (pdfFiles.length === 1
          ? pdfFiles[0].name
          : `${pdfFiles[0].name} + ${pdfFiles.length - 1} more`);

      // Create the empty isolated chat immediately (~0.3s) and upload files concurrently inside it
      const response = await apiFetch(API_ENDPOINTS.chats, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: defaultTitle.slice(0, 160) }),
      });

      const data = await response.json().catch(() => null);

      if (response.status === 401) {
        navigate("/login", { replace: true, state: { from: "/get-pdf" } });
        return;
      }

      if (!response.ok || !data?.chat?.chat_id) {
        setError(parseApiError(data, "Could not start chat. Please try again."));
        return;
      }

      const newChat = data.chat;
      setCachedConversation(newChat.chat_id, newChat, [], []);
      upsertChatInList(newChat);
      navigate(`/chat/${newChat.chat_id}`, {
        state: { pendingFiles: pdfFiles },
      });
    } catch (requestError) {
      if (import.meta.env.DEV) {
        console.error(requestError);
      }
      setError("Could not reach the backend server. Please try again.");
    } finally {
      setIsUploading(false);
    }
  };

  const confirmDeleteChat = async () => {
    if (!deleteTarget || deletingId) return;
    const result = await deleteChat(deleteTarget.chat_id);
    if (!result.ok) {
      setError(result.error || "Could not delete chat.");
    }
    setDeleteTarget(null);
  };

  return (
    <main className={`chat-shell ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <HistorySidebar
        chats={chats}
        isLoading={isLoadingHistory}
        error={historyError}
        deletingId={deletingId}
        renamingId={renamingId}
        isOpenMobile={isMobileSidebarOpen}
        isCollapsed={isSidebarCollapsed}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        onRetry={() => fetchChats({ showLoading: true })}
        onRequestDelete={(chat) => setDeleteTarget(chat)}
        onRename={renameChat}
      />

      <section className="chat-workspace upload-workspace">
        <header className="chat-page-header">
          <div className="chat-header-left">
            <button
              type="button"
              className="icon-button mobile-only"
              onClick={() => setIsMobileSidebarOpen(true)}
              aria-label="Open history"
              title="Open history"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>

            {isSidebarCollapsed && (
              <button
                type="button"
                className="icon-button desktop-only"
                onClick={() => setIsSidebarCollapsed(false)}
                aria-label="Expand history sidebar"
                title="Show history"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                  <polyline points="13 9 16 12 13 15" />
                </svg>
              </button>
            )}

            <div className="chat-title-block">
              <p className="eyebrow">New Multi-PDF Chat</p>
              <h2>Upload one or more PDFs</h2>
            </div>
          </div>

          {chats.length > 0 && (
            <button
              type="button"
              className="button ghost-button small-button"
              onClick={() => navigate(`/chat/${chats[0].chat_id}`)}
              disabled={isUploading}
            >
              Recent Chat
            </button>
          )}
        </header>

        <div className="upload-scroll-area">
          <div className="upload-panel loading-anchor">
            {isUploading && (
              <div className="loading-overlay" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <strong>
                  Uploading {pdfFiles.length} {pdfFiles.length === 1 ? "PDF" : "PDFs"}
                </strong>
                <span>Extracting text &amp; indexing securely...</span>
              </div>
            )}

            <p className="eyebrow">New Conversation</p>
            <h2>Choose PDFs to start chatting.</h2>
            <p className="lead">
              Select up to {MAX_PDFS_PER_CHAT} PDFs (max {MAX_UPLOAD_SIZE_MB} MB each). You can also
              add or remove PDFs anytime inside the chat.
            </p>

            <form className="upload-form" onSubmit={handleSubmit}>
              <label
                className={`dropzone ${isDragging ? "dragging" : ""}`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <span>
                  <strong>Drop in your PDFs</strong>
                  <br />
                  or browse to select one or multiple files
                </span>
                <input
                  className="file-input"
                  name="files"
                  type="file"
                  accept=".pdf,application/pdf"
                  multiple
                  onChange={handleFileChange}
                  disabled={isUploading}
                />
              </label>

              {pdfFiles.length > 0 && (
                <div className="selected-files-list">
                  {pdfFiles.map((file, index) => (
                    <div className="selected-file-chip" key={`${file.name}-${file.size}-${index}`}>
                      <span className="pdf-row-icon" aria-hidden="true">PDF</span>
                      <div className="selected-file-copy">
                        <strong title={file.name}>{file.name}</strong>
                        <span>{formatBytes(file.size)}</span>
                      </div>
                      <button
                        type="button"
                        className="selected-file-remove"
                        aria-label={`Remove ${file.name}`}
                        disabled={isUploading}
                        onClick={() => removeFileAt(index)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {pdfFiles.length > 1 && (
                <label className="field-group">
                  <span>Chat title (optional)</span>
                  <input
                    type="text"
                    value={chatTitle}
                    maxLength={160}
                    placeholder="e.g. Resume vs Job Description"
                    onChange={(e) => setChatTitle(e.target.value)}
                    disabled={isUploading}
                  />
                </label>
              )}

              {error && (
                <p className="chat-error" role="alert">
                  {error}
                </p>
              )}

              <div className="action-row">
                <button className="button" type="submit" disabled={isUploading}>
                  {isUploading && <span className="button-spinner" aria-hidden="true" />}
                  {isUploading
                    ? "Uploading..."
                    : pdfFiles.length > 1
                      ? `Start Chat with ${pdfFiles.length} PDFs`
                      : "Submit and Go to Chat"}
                </button>
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => navigate("/")}
                  disabled={isUploading}
                >
                  Back Home
                </button>
              </div>
            </form>
          </div>
        </div>
      </section>

      {deleteTarget && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          onClick={() => !deletingId && setDeleteTarget(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 id="delete-modal-title">Delete chat?</h3>
            <p className="lead modal-copy">
              This will permanently remove <strong>{deleteTarget.title}</strong> and its saved
              messages. Any PDF used only in this chat will be deleted; shared PDFs will stay
              available in your other chats.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary small-button"
                onClick={() => setDeleteTarget(null)}
                disabled={Boolean(deletingId)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger-button small-button"
                onClick={confirmDeleteChat}
                disabled={Boolean(deletingId)}
              >
                {deletingId ? "Deleting..." : "Delete chat"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};

export default GetPdf;
