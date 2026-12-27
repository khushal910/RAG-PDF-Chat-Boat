import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import { useAuth } from "../context/AuthContext.jsx";

const WELCOME_MESSAGE = {
  role: "assistant",
  content:
    "Your PDF workspace is ready. Ask a question about the uploaded document to begin.",
  sources: [],
};

const formatDate = (isoString) => {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

const Chat = () => {
  const { pdf_id } = useParams();
  const navigate = useNavigate();
  const { user, logout, logoutAll } = useAuth();
  const hasPdfId = Boolean(pdf_id);

  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [currentDocument, setCurrentDocument] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deletingId, setDeletingId] = useState("");
  const [sendingPdfId, setSendingPdfId] = useState("");
  const [failedState, setFailedState] = useState({ pdfId: "", prompt: "" });
  const [error, setError] = useState("");
  const [documentMissing, setDocumentMissing] = useState(false);

  const isSending = Boolean(pdf_id) && sendingPdfId === pdf_id;
  const failedPrompt = failedState.pdfId === pdf_id ? failedState.prompt : "";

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
      if (event.key === "Escape" && deleteTarget) {
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteTarget]);

  const refreshDocuments = useCallback(async () => {
    if (!API_ENDPOINTS.pdfs) {
      return [];
    }

    try {
      const response = await apiFetch(API_ENDPOINTS.pdfs);
      if (!response.ok) {
        return [];
      }
      const data = await response.json().catch(() => null);
      const list = Array.isArray(data?.documents) ? data.documents : [];
      setDocuments(list);
      return list;
    } catch (requestError) {
      console.error("Failed to load PDF history:", requestError);
      return [];
    }
  }, []);

  useEffect(() => {
    if (!API_ENDPOINTS.pdfs) {
      return;
    }

    let cancelled = false;

    const loadDocuments = async () => {
      setIsLoadingHistory(true);
      try {
        const response = await apiFetch(API_ENDPOINTS.pdfs);
        if (!response.ok || cancelled) {
          return;
        }
        const data = await response.json().catch(() => null);
        if (!cancelled) {
          setDocuments(Array.isArray(data?.documents) ? data.documents : []);
        }
      } catch (requestError) {
        console.error("Failed to load PDF history:", requestError);
      } finally {
        if (!cancelled) {
          setIsLoadingHistory(false);
        }
      }
    };

    loadDocuments();

    return () => {
      cancelled = true;
    };
  }, []);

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

  const confirmDeleteDocument = async () => {
    if (!deleteTarget || deletingId) return;

    const { pdf_id: targetPdfId } = deleteTarget;
    setDeletingId(targetPdfId);
    try {
      const response = await apiFetch(API_ENDPOINTS.pdfDetail(targetPdfId), {
        method: "DELETE",
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(parseApiError(data, "Failed to delete PDF."));
      }

      const remaining = documents.filter((doc) => doc.pdf_id !== targetPdfId);
      setDocuments(remaining);
      setDeleteTarget(null);

      if (targetPdfId === pdf_id) {
        if (remaining.length > 0) {
          navigate(`/chat/${remaining[0].pdf_id}`);
        } else {
          navigate("/get-pdf");
        }
      }
    } catch (requestError) {
      setError(requestError.message || "Could not delete PDF.");
      setDeleteTarget(null);
    } finally {
      setDeletingId("");
    }
  };

  const sendMessage = async (rawMessage, { appendUserMessage = true } = {}) => {
    const message = rawMessage.trim();
    if (!message || isSending || documentMissing) return;

    if (!hasPdfId) {
      setError("Missing PDF ID. Please upload a PDF first.");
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
        { role: "user", content: message, sources: [] },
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
        refreshDocuments();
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
        },
      ]);
      refreshDocuments();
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

  const handleSignOut = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const handleSignOutAll = async () => {
    await logoutAll();
    navigate("/login", { replace: true });
  };

  const statusText = isSending
    ? "Thinking"
    : isLoadingChat
      ? "Loading"
      : documentMissing
        ? "Missing"
        : "Ready";

  return (
    <main className="chat-shell">
      <aside className="history-sidebar" aria-label="Chat history">
        <div className="history-header">
          <strong>History</strong>
          <button
            type="button"
            className="new-pdf-button"
            onClick={() => navigate("/get-pdf")}
          >
            + New PDF
          </button>
        </div>

        <div className="history-list">
          {isLoadingHistory && documents.length === 0 && (
            <p className="history-empty">Loading documents...</p>
          )}

          {!isLoadingHistory && documents.length === 0 && (
            <p className="history-empty">No uploaded PDFs yet.</p>
          )}

          {documents.map((doc) => {
            const isActive = doc.pdf_id === pdf_id;
            const metaParts = [];
            if (doc.page_count) {
              metaParts.push(`${doc.page_count} ${doc.page_count === 1 ? "page" : "pages"}`);
            }
            const formattedDate = formatDate(doc.updated_at || doc.created_at);
            if (formattedDate) {
              metaParts.push(formattedDate);
            }

            return (
              <div
                key={doc.pdf_id}
                role="button"
                tabIndex={0}
                className={`history-item ${isActive ? "active" : ""}`}
                onClick={() => navigate(`/chat/${doc.pdf_id}`)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    navigate(`/chat/${doc.pdf_id}`);
                  }
                }}
              >
                <div className="history-item-copy">
                  <strong title={doc.filename}>{doc.filename}</strong>
                  {metaParts.length > 0 && <span>{metaParts.join(" · ")}</span>}
                </div>
                <button
                  type="button"
                  className="history-delete-button"
                  aria-label={`Delete ${doc.filename}`}
                  title="Delete PDF"
                  disabled={deletingId === doc.pdf_id}
                  onClick={(event) => {
                    event.stopPropagation();
                    setDeleteTarget(doc);
                  }}
                >
                  {deletingId === doc.pdf_id ? "..." : "×"}
                </button>
              </div>
            );
          })}
        </div>

        <div className="sidebar-account">
          <div className="sidebar-account-info">
            <strong title={user?.name}>{user?.name || "Account"}</strong>
            <span title={user?.email}>{user?.email}</span>
          </div>
          <div className="sidebar-account-actions">
            <button type="button" className="account-link-button" onClick={handleSignOut}>
              Sign out
            </button>
            <button
              type="button"
              className="account-link-button danger"
              onClick={handleSignOutAll}
              title="Revoke all active 7-day sessions across devices"
            >
              Sign out all
            </button>
          </div>
        </div>
      </aside>

      <section className="chat-workspace">
        <header className="chat-page-header">
          <div className="chat-title-block">
            <p className="eyebrow">PDF Chat</p>
            <h2 title={currentDocument?.filename || "Document conversation"}>
              {currentDocument?.filename || "Document conversation"}
            </h2>
            {!hasPdfId && <p className="chat-error">Upload a PDF before sending a message.</p>}
          </div>
          <span className="status-pill">{statusText}</span>
        </header>

        <div className="chat-panel">
          <div className="messages" aria-label="Chat messages">
            {messages.map((chatMessage, index) => (
              <div
                className={`message-wrap ${chatMessage.role}`}
                key={`${chatMessage.role}-${chatMessage.created_at || index}-${index}`}
              >
                <div className={`message ${chatMessage.role}`}>
                  {chatMessage.content}
                </div>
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
              </div>
            ))}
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
