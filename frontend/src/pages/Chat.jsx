import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import HistorySidebar from "../components/HistorySidebar.jsx";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import useDocuments from "../hooks/useDocuments.js";

const WELCOME_MESSAGE = {
  role: "assistant",
  content:
    "Your PDF workspace is ready. Ask a question about the uploaded document to begin.",
  sources: [],
};

const STARTER_PROMPTS = [
  "Summarize the main points of this document.",
  "List the key takeaways and conclusions.",
  "Extract important dates, numbers, or action items.",
];

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatMessageTime = (isoString) => {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
};

const Chat = () => {
  const { pdf_id } = useParams();
  const navigate = useNavigate();
  const hasPdfId = Boolean(pdf_id);

  const {
    documents,
    isLoadingHistory,
    historyError,
    renamingId,
    deletingId,
    fetchDocuments,
    renameDocument,
    deleteDocument,
    clearDocumentPreview,
  } = useDocuments();

  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [currentDocument, setCurrentDocument] = useState(null);
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [showClearModal, setShowClearModal] = useState(false);
  const [isClearingChat, setIsClearingChat] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sendingPdfId, setSendingPdfId] = useState("");
  const [failedState, setFailedState] = useState({ pdfId: "", prompt: "" });
  const [error, setError] = useState("");
  const [documentMissing, setDocumentMissing] = useState(false);

  const isSending = Boolean(pdf_id) && sendingPdfId === pdf_id;
  const failedPrompt = failedState.pdfId === pdf_id ? failedState.prompt : "";
  const hasUserMessages = messages.some((msg) => msg.role === "user");
  const displayedDocument = hasPdfId
    ? currentDocument?.pdf_id === pdf_id
      ? currentDocument
      : documents.find((doc) => doc.pdf_id === pdf_id) || null
    : null;

  const messagesEndRef = useRef(null);
  const chatAbortRef = useRef(null);
  const activePdfIdRef = useRef(pdf_id);

  useEffect(() => {
    activePdfIdRef.current = pdf_id;
    // Cancel any in-flight chat request from the previous PDF to avoid cross-PDF state leaks
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
  }, [pdf_id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, error]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (deleteTarget && !deletingId) setDeleteTarget(null);
        if (showClearModal && !isClearingChat) setShowClearModal(false);
        if (isMobileSidebarOpen) setIsMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteTarget, deletingId, showClearModal, isClearingChat, isMobileSidebarOpen]);

  useEffect(() => {
    if (!hasPdfId || !API_ENDPOINTS.pdfDetail(pdf_id)) {
      return;
    }

    const controller = new AbortController();

    const loadConversation = async () => {
      setIsLoadingChat(true);
      setError("");
      setDocumentMissing(false);
      try {
        const response = await apiFetch(API_ENDPOINTS.pdfDetail(pdf_id), {
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null);

        if (controller.signal.aborted) return;

        if (response.status === 401) {
          navigate("/login", { replace: true, state: { from: `/chat/${pdf_id}` } });
          return;
        }

        if (response.status === 404) {
          setCurrentDocument(null);
          setDocumentMissing(true);
          setMessages([WELCOME_MESSAGE]);
          setError("This PDF was not found. Upload a new PDF or pick one from History.");
          return;
        }

        if (!response.ok) {
          throw new Error(parseApiError(data, "Could not load conversation history."));
        }

        setCurrentDocument(data?.document || null);
        const savedMessages = Array.isArray(data?.messages) ? data.messages : [];
        setMessages(savedMessages.length > 0 ? savedMessages : [WELCOME_MESSAGE]);
      } catch (requestError) {
        if (requestError.name !== "AbortError") {
          setError(requestError.message || "Could not load conversation history.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingChat(false);
        }
      }
    };

    loadConversation();

    return () => {
      controller.abort();
    };
  }, [hasPdfId, pdf_id, navigate]);

  const handleRename = async (targetPdfId, newFilename) => {
    const result = await renameDocument(targetPdfId, newFilename);
    if (result.ok && targetPdfId === pdf_id && result.document) {
      setCurrentDocument((prev) =>
        prev ? { ...prev, filename: result.document.filename } : result.document,
      );
    }
    return result;
  };

  const confirmDeleteDocument = async () => {
    if (!deleteTarget || deletingId) return;

    const { pdf_id: targetPdfId } = deleteTarget;
    const result = await deleteDocument(targetPdfId);

    if (!result.ok) {
      setError(result.error || "Could not delete PDF.");
      setDeleteTarget(null);
      return;
    }

    setDeleteTarget(null);
    if (targetPdfId === pdf_id) {
      if (result.remaining.length > 0) {
        navigate(`/chat/${result.remaining[0].pdf_id}`);
      } else {
        navigate("/get-pdf");
      }
    }
  };

  const confirmClearChat = async () => {
    if (!hasPdfId || isClearingChat) return;

    setIsClearingChat(true);
    try {
      const response = await apiFetch(API_ENDPOINTS.pdfMessages(pdf_id), {
        method: "DELETE",
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(parseApiError(data, "Could not clear chat history."));
      }

      setMessages([WELCOME_MESSAGE]);
      setError("");
      setFailedState({ pdfId: "", prompt: "" });
      setCurrentDocument((prev) => (prev ? { ...prev, message_count: 0 } : prev));
      clearDocumentPreview(pdf_id);
      setShowClearModal(false);
    } catch (requestError) {
      setError(requestError.message || "Could not clear chat history.");
      setShowClearModal(false);
    } finally {
      setIsClearingChat(false);
    }
  };

  const sendMessage = async (rawMessage, { appendUserMessage = true } = {}) => {
    const message = rawMessage.trim();
    if (!message || isSending || documentMissing) return;

    if (!hasPdfId) {
      setError("Select a PDF from History or upload a new one first.");
      return;
    }

    const chatApi = API_ENDPOINTS.chat;
    if (!chatApi) {
      setError("API URL is not configured. Set VITE_API_BASE_URL in your environment.");
      return;
    }

    const requestPdfId = pdf_id;
    const controller = new AbortController();
    chatAbortRef.current = controller;

    setInput("");
    setError("");
    setFailedState({ pdfId: "", prompt: "" });
    setSendingPdfId(requestPdfId);
    if (appendUserMessage) {
      setMessages((currentMessages) => [
        ...currentMessages,
        { role: "user", content: message, sources: [], created_at: new Date().toISOString() },
      ]);
    }

    try {
      const response = await apiFetch(chatApi, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          pdf_id: requestPdfId,
          message,
        }),
      });

      if (controller.signal.aborted || activePdfIdRef.current !== requestPdfId) {
        return;
      }

      const data = await response.json().catch(() => null);

      if (response.status === 401) {
        navigate("/login", { replace: true, state: { from: `/chat/${requestPdfId}` } });
        return;
      }

      if (response.status === 404) {
        setDocumentMissing(true);
        fetchDocuments();
        throw new Error(parseApiError(data, "This PDF was deleted. Please pick another document."));
      }

      if (!response.ok) {
        throw new Error(parseApiError(data, "Chat request failed. Please try again."));
      }

      const assistantMessage = data?.message || data?.answer;
      if (!assistantMessage) {
        throw new Error("Backend did not return a chat message.");
      }

      setMessages((currentMessages) => [
        ...currentMessages,
        {
          role: "assistant",
          content: assistantMessage,
          sources: Array.isArray(data?.sources) ? data.sources : [],
          created_at: new Date().toISOString(),
        },
      ]);
      setCurrentDocument((prev) =>
        prev ? { ...prev, message_count: (prev.message_count || 0) + 2 } : prev,
      );
      fetchDocuments();
    } catch (requestError) {
      if (requestError.name === "AbortError" || activePdfIdRef.current !== requestPdfId) {
        return;
      }
      setError(requestError.message || "Could not get an answer from the backend.");
      setFailedState({ pdfId: requestPdfId, prompt: message });
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
      }
      if (activePdfIdRef.current === requestPdfId) {
        setSendingPdfId((current) => (current === requestPdfId ? "" : current));
      }
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    sendMessage(input, { appendUserMessage: true });
  };

  const handleInputKeyDown = (event) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage(input, { appendUserMessage: true });
    }
  };

  const statusText = !hasPdfId
    ? "History"
    : isSending
      ? "Thinking"
      : isLoadingChat
        ? "Loading"
        : documentMissing
          ? "Missing"
          : "Ready";

  const statusVariant = !hasPdfId
    ? "neutral"
    : isSending
      ? "thinking"
      : isLoadingChat
        ? "neutral"
        : documentMissing
          ? "error"
          : "ready";

  const headerMetaParts = [];
  if (hasPdfId && displayedDocument) {
    if (displayedDocument.page_count) {
      headerMetaParts.push(
        `${displayedDocument.page_count} ${displayedDocument.page_count === 1 ? "page" : "pages"}`,
      );
    }
    const sizeText = formatBytes(displayedDocument.size_bytes);
    if (sizeText) headerMetaParts.push(sizeText);
    if (displayedDocument.message_count > 0) {
      headerMetaParts.push(
        `${displayedDocument.message_count} ${displayedDocument.message_count === 1 ? "message" : "messages"}`,
      );
    }
  }

  return (
    <main className={`chat-shell ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <HistorySidebar
        documents={documents}
        activePdfId={pdf_id || ""}
        isLoading={isLoadingHistory}
        error={historyError}
        deletingId={deletingId}
        renamingId={renamingId}
        isOpenMobile={isMobileSidebarOpen}
        isCollapsed={isSidebarCollapsed}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        onRetry={() => fetchDocuments({ showLoading: true })}
        onRequestDelete={(doc) => setDeleteTarget(doc)}
        onRename={handleRename}
      />

      <section className="chat-workspace">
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
              <p className="eyebrow">{hasPdfId ? "PDF Chat" : "Workspace History"}</p>
              <h2 title={hasPdfId ? displayedDocument?.filename || "Loading document..." : "Your documents"}>
                {hasPdfId
                  ? displayedDocument?.filename || (isLoadingChat ? "Loading document..." : "Document conversation")
                  : "Pick a conversation"}
              </h2>
              {headerMetaParts.length > 0 && (
                <p className="chat-meta-line">{headerMetaParts.join(" · ")}</p>
              )}
            </div>
          </div>

          <div className="chat-header-actions">
            {hasPdfId && hasUserMessages && !documentMissing && (
              <button
                type="button"
                className="button ghost-button small-button"
                onClick={() => setShowClearModal(true)}
                disabled={isSending || isClearingChat}
                title="Clear messages while keeping this PDF indexed"
              >
                Clear chat
              </button>
            )}
            <span className={`status-pill ${statusVariant}`}>{statusText}</span>
          </div>
        </header>

        {!hasPdfId ? (
          <div className="workspace-empty-state">
            <div className="workspace-empty-card">
              <div className="empty-icon-circle large" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <h3>{documents.length > 0 ? "Continue a conversation" : "Start your first PDF chat"}</h3>
              <p className="lead">
                {documents.length > 0
                  ? "Select a previously uploaded PDF from the History sidebar, or upload a new document to start asking questions."
                  : "Upload a PDF to index it securely, ask direct questions, and keep every chat saved in your history."}
              </p>

              <div className="action-row centered">
                <button type="button" className="button" onClick={() => navigate("/get-pdf")}>
                  Upload New PDF
                </button>
                {documents.length > 0 && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => navigate(`/chat/${documents[0].pdf_id}`)}
                  >
                    Open Latest Chat
                  </button>
                )}
              </div>

              {documents.length > 0 && (
                <div className="recent-grid">
                  {documents.slice(0, 4).map((doc) => (
                    <button
                      type="button"
                      key={doc.pdf_id}
                      className="recent-card"
                      onClick={() => navigate(`/chat/${doc.pdf_id}`)}
                    >
                      <strong title={doc.filename}>{doc.filename}</strong>
                      <span>
                        {doc.last_message
                          ? doc.last_message
                          : `${doc.page_count || 0} pages · Ready to chat`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="chat-panel">
            <div className="messages" aria-label="Chat messages">
              {messages.map((chatMessage, index) => {
                const timestamp = formatMessageTime(chatMessage.created_at);
                return (
                  <div
                    className={`message-wrap ${chatMessage.role}`}
                    key={`${chatMessage.role}-${chatMessage.created_at || index}-${index}`}
                  >
                    <div className={`message ${chatMessage.role}`}>
                      {chatMessage.content}
                    </div>
                    <div className="message-footer">
                      {chatMessage.role === "assistant" &&
                        Array.isArray(chatMessage.sources) &&
                        chatMessage.sources.length > 0 && (
                          <div className="source-chips" aria-label="Cited pages">
                            {chatMessage.sources.map((src) => (
                              <span className="source-chip" key={`p-${src.page}`}>
                                p. {src.page}
                              </span>
                            ))}
                          </div>
                        )}
                      {timestamp && <span className="message-time">{timestamp}</span>}
                    </div>
                  </div>
                );
              })}

              {!isLoadingChat && !isSending && !hasUserMessages && !documentMissing && (
                <div className="starter-prompts" aria-label="Suggested questions">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      type="button"
                      key={prompt}
                      className="starter-prompt-chip"
                      onClick={() => sendMessage(prompt, { appendUserMessage: true })}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}

              {isSending && (
                <div className="message assistant loading-message" role="status" aria-live="polite">
                  <span className="typing-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  Generating answer...
                </div>
              )}
              {error && (
                <div className="inline-error-row" role="alert">
                  <p className="chat-error">{error}</p>
                  {failedPrompt && !documentMissing && (
                    <button
                      type="button"
                      className="retry-button"
                      onClick={() => sendMessage(failedPrompt, { appendUserMessage: false })}
                      disabled={isSending}
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            <form className="composer" onSubmit={handleSubmit}>
              <input
                type="text"
                value={input}
                maxLength={2000}
                placeholder="Ask anything about your PDF..."
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleInputKeyDown}
                disabled={isSending || isLoadingChat || documentMissing}
              />
              <button
                className="button"
                type="submit"
                disabled={isSending || isLoadingChat || documentMissing || !input.trim()}
              >
                {isSending && <span className="button-spinner" aria-hidden="true" />}
                {isSending ? "Generating..." : "Send"}
              </button>
            </form>
          </div>
        )}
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
            <h3 id="delete-modal-title">Delete PDF?</h3>
            <p className="lead modal-copy">
              This will permanently remove <strong>{deleteTarget.filename}</strong>, its indexed chunks, and its chat history.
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
                onClick={confirmDeleteDocument}
                disabled={Boolean(deletingId)}
              >
                {deletingId ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showClearModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-modal-title"
          onClick={() => !isClearingChat && setShowClearModal(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 id="clear-modal-title">Clear chat history?</h3>
            <p className="lead modal-copy">
              This removes all saved messages for <strong>{displayedDocument?.filename || "this PDF"}</strong>. Your PDF stays uploaded and indexed so you can start a fresh conversation.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary small-button"
                onClick={() => setShowClearModal(false)}
                disabled={isClearingChat}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger-button small-button"
                onClick={confirmClearChat}
                disabled={isClearingChat}
              >
                {isClearingChat ? "Clearing..." : "Clear chat"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};

export default Chat;
