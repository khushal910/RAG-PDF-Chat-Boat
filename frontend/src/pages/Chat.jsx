import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import HistorySidebar from "../components/HistorySidebar.jsx";
import MarkdownMessage from "../components/MarkdownMessage.jsx";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import useDocuments from "../hooks/useDocuments.js";
import {
  fetchConversationCached,
  getCachedConversation,
  isConversationCacheFresh,
  preloadConversation,
  setCachedConversation,
} from "../utils/chatCache.js";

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
  } = useDocuments();

  const [input, setInput] = useState("");
  const [chatState, setChatState] = useState(() => {
    const cached = pdf_id ? getCachedConversation(pdf_id) : null;
    if (cached) {
      return {
        pdfId: pdf_id,
        document: cached.document,
        messages: cached.messages.length > 0 ? cached.messages : [WELCOME_MESSAGE],
      };
    }
    return { pdfId: "", document: null, messages: [WELCOME_MESSAGE] };
  });
  const [loadingPdfId, setLoadingPdfId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [copiedKey, setCopiedKey] = useState("");
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sendingPdfId, setSendingPdfId] = useState("");
  const [failedState, setFailedState] = useState({ pdfId: "", prompt: "" });
  const [errorState, setErrorState] = useState({ pdfId: "", message: "" });
  const [missingPdfId, setMissingPdfId] = useState("");

  // Derive active view synchronously from live state or temporary browser cache (0ms switch)
  const cachedForRoute = hasPdfId ? getCachedConversation(pdf_id) : null;
  const isStateSynced = hasPdfId && chatState.pdfId === pdf_id;
  const messages = useMemo(() => {
    if (isStateSynced) {
      return chatState.messages;
    }
    if (cachedForRoute && cachedForRoute.messages.length > 0) {
      return cachedForRoute.messages;
    }
    return [WELCOME_MESSAGE];
  }, [isStateSynced, chatState.messages, cachedForRoute]);
  const currentDocument = isStateSynced ? chatState.document : cachedForRoute?.document || null;
  const isLoadingChat = hasPdfId && loadingPdfId === pdf_id && !isStateSynced && !cachedForRoute;
  const documentMissing = hasPdfId && missingPdfId === pdf_id;
  const error = hasPdfId && errorState.pdfId === pdf_id ? errorState.message : "";
  const isSending = hasPdfId && sendingPdfId === pdf_id;
  const failedPrompt = failedState.pdfId === pdf_id ? failedState.prompt : "";
  const hasUserMessages = messages.some((msg) => msg.role === "user");
  const displayedDocument = hasPdfId
    ? currentDocument?.pdf_id === pdf_id
      ? currentDocument
      : documents.find((doc) => doc.pdf_id === pdf_id) || null
    : null;

  const setError = (message) => {
    setErrorState({ pdfId: pdf_id || "", message: message || "" });
  };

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
        if (isMobileSidebarOpen) setIsMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteTarget, deletingId, isMobileSidebarOpen]);

  useEffect(() => {
    if (!hasPdfId || !API_ENDPOINTS.pdfDetail(pdf_id)) {
      return;
    }

    const requestPdfId = pdf_id;
    const cached = getCachedConversation(requestPdfId);
    const shouldSkipNetwork = cached && isConversationCacheFresh(requestPdfId);
    let cancelled = false;

    const loadConversation = async () => {
      if (shouldSkipNetwork) {
        setChatState({
          pdfId: requestPdfId,
          document: cached.document,
          messages: cached.messages.length > 0 ? cached.messages : [WELCOME_MESSAGE],
        });
        setErrorState({ pdfId: "", message: "" });
        setMissingPdfId("");
        return;
      }

      if (!cached) {
        setLoadingPdfId(requestPdfId);
      }

      const result = await fetchConversationCached(requestPdfId);

      if (cancelled || activePdfIdRef.current !== requestPdfId) {
        return;
      }

      setLoadingPdfId((current) => (current === requestPdfId ? "" : current));

      if (result.status === 401) {
        navigate("/login", { replace: true, state: { from: `/chat/${requestPdfId}` } });
        return;
      }

      if (result.status === 404) {
        setMissingPdfId(requestPdfId);
        setChatState({ pdfId: requestPdfId, document: null, messages: [WELCOME_MESSAGE] });
        setErrorState({ pdfId: requestPdfId, message: result.error });
        return;
      }

      if (!result.ok) {
        // Keep showing cached messages if background revalidation fails transiently
        if (!cached) {
          setErrorState({
            pdfId: requestPdfId,
            message: result.error || "Could not load conversation history.",
          });
        }
        return;
      }

      setMissingPdfId("");
      setErrorState({ pdfId: "", message: "" });
      setChatState({
        pdfId: requestPdfId,
        document: result.document,
        messages: result.messages.length > 0 ? result.messages : [WELCOME_MESSAGE],
      });
    };

    loadConversation();

    return () => {
      cancelled = true;
    };
  }, [hasPdfId, pdf_id, navigate]);

  const handleRename = async (targetPdfId, newFilename) => {
    const result = await renameDocument(targetPdfId, newFilename);
    if (result.ok && targetPdfId === pdf_id && result.document) {
      setChatState((prev) =>
        prev.pdfId === targetPdfId
          ? {
              ...prev,
              document: prev.document
                ? { ...prev.document, filename: result.document.filename }
                : result.document,
            }
          : prev,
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

  const handleCopyMessage = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? "" : current));
      }, 1600);
    } catch {
      setCopiedKey("");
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
    const baseMessages =
      chatState.pdfId === requestPdfId
        ? chatState.messages
        : cachedForRoute && cachedForRoute.messages.length > 0
          ? cachedForRoute.messages
          : [WELCOME_MESSAGE];
    const baseDocument =
      chatState.pdfId === requestPdfId
        ? chatState.document
        : cachedForRoute?.document || displayedDocument;

    const controller = new AbortController();
    chatAbortRef.current = controller;

    setInput("");
    setError("");
    setFailedState({ pdfId: "", prompt: "" });
    setSendingPdfId(requestPdfId);

    const optimisticMessages = appendUserMessage
      ? [
          ...baseMessages,
          { role: "user", content: message, sources: [], created_at: new Date().toISOString() },
        ]
      : baseMessages;

    if (appendUserMessage) {
      setChatState({
        pdfId: requestPdfId,
        document: baseDocument,
        messages: optimisticMessages,
      });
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
        setMissingPdfId(requestPdfId);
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

      const nextAssistant = {
        role: "assistant",
        content: assistantMessage,
        sources: Array.isArray(data?.sources) ? data.sources : [],
        created_at: new Date().toISOString(),
      };
      const updatedMessages = [...optimisticMessages, nextAssistant];
      const updatedDocument = baseDocument
        ? { ...baseDocument, message_count: (baseDocument.message_count || 0) + 2 }
        : null;

      setChatState({
        pdfId: requestPdfId,
        document: updatedDocument,
        messages: updatedMessages,
      });
      // Save only real persisted turns (exclude welcome placeholder) into browser cache
      const persistable = updatedMessages.filter((msg) => msg !== WELCOME_MESSAGE);
      setCachedConversation(requestPdfId, updatedDocument, persistable);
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
                      onMouseEnter={() => preloadConversation(doc.pdf_id)}
                      onFocus={() => preloadConversation(doc.pdf_id)}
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
                const messageKey = `${chatMessage.role}-${chatMessage.created_at || index}-${index}`;
                const isAssistant = chatMessage.role === "assistant";
                return (
                  <div className={`message-wrap ${chatMessage.role}`} key={messageKey}>
                    <div className={`message ${chatMessage.role}`}>
                      {isAssistant ? (
                        <MarkdownMessage content={chatMessage.content} />
                      ) : (
                        chatMessage.content
                      )}
                    </div>
                    <div className="message-footer">
                      {isAssistant &&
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
                      {isAssistant && index > 0 && (
                        <button
                          type="button"
                          className="copy-answer-button"
                          onClick={() => handleCopyMessage(messageKey, chatMessage.content)}
                          title="Copy answer"
                        >
                          {copiedKey === messageKey ? "Copied" : "Copy"}
                        </button>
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
    </main>
  );
};

export default Chat;
