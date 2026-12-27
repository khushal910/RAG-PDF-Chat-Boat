import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { API_ENDPOINTS } from "../config/api.js";

const WELCOME_MESSAGE = {
  role: "assistant",
  content:
    "Your PDF workspace is ready. Ask a question about the uploaded document to begin.",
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
  const hasPdfId = Boolean(pdf_id);

  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [currentDocument, setCurrentDocument] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [isLoadingChat, setIsLoadingChat] = useState(false);
  const [deletingId, setDeletingId] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState("");
  const [documentMissing, setDocumentMissing] = useState(false);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, error]);

  const refreshDocuments = useCallback(async () => {
    if (!API_ENDPOINTS.pdfs) {
      return [];
    }

    try {
      const response = await fetch(API_ENDPOINTS.pdfs);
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
        const response = await fetch(API_ENDPOINTS.pdfs);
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

    let cancelled = false;

    const loadConversation = async () => {
      setIsLoadingChat(true);
      setError("");
      setDocumentMissing(false);
      try {
        const response = await fetch(API_ENDPOINTS.pdfDetail(pdf_id));
        const data = await response.json().catch(() => null);

        if (cancelled) return;

        if (response.status === 404) {
          setCurrentDocument(null);
          setDocumentMissing(true);
          setMessages([WELCOME_MESSAGE]);
          setError("This PDF was not found. Upload a new PDF or pick one from History.");
          return;
        }

        if (!response.ok) {
          throw new Error(data?.detail || "Could not load conversation history.");
        }

        setCurrentDocument(data?.document || null);
        const savedMessages = Array.isArray(data?.messages) ? data.messages : [];
        setMessages(savedMessages.length > 0 ? savedMessages : [WELCOME_MESSAGE]);
      } catch (requestError) {
        if (!cancelled) {
          setError(requestError.message || "Could not load conversation history.");
        }
      } finally {
        if (!cancelled) {
          setIsLoadingChat(false);
        }
      }
    };

    loadConversation();

    return () => {
      cancelled = true;
    };
  }, [hasPdfId, pdf_id]);

  const handleDeleteDocument = async (event, targetPdfId, filename) => {
    event.stopPropagation();

    if (!API_ENDPOINTS.pdfDetail(targetPdfId) || deletingId) {
      return;
    }

    const confirmed = window.confirm(`Delete "${filename}" and its chat history?`);
    if (!confirmed) {
      return;
    }

    setDeletingId(targetPdfId);
    try {
      const response = await fetch(API_ENDPOINTS.pdfDetail(targetPdfId), {
        method: "DELETE",
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.detail || "Failed to delete PDF.");
      }

      const remaining = documents.filter((doc) => doc.pdf_id !== targetPdfId);
      setDocuments(remaining);

      if (targetPdfId === pdf_id) {
        if (remaining.length > 0) {
          navigate(`/chat/${remaining[0].pdf_id}`);
        } else {
          navigate("/get-pdf");
        }
      }
    } catch (requestError) {
      setError(requestError.message || "Could not delete PDF.");
    } finally {
      setDeletingId("");
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    const message = input.trim();

    if (!message || isSending || documentMissing) {
      return;
    }

    if (!hasPdfId) {
      setError("Missing PDF ID. Please upload a PDF first.");
      return;
    }

    const chatApi = API_ENDPOINTS.chat;
    if (!chatApi) {
      setError("API URL is not configured. Set VITE_API_BASE_URL in your environment.");
      return;
    }

    setInput("");
    setError("");
    setIsSending(true);
    setMessages((currentMessages) => [
      ...currentMessages,
      { role: "user", content: message },
    ]);

    try {
      const response = await fetch(chatApi, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          pdf_id,
          message,
        }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        const detail = Array.isArray(data?.detail)
          ? data.detail.map((entry) => entry.msg).join(", ")
          : data?.detail || data?.message || "Chat request failed";

        throw new Error(detail);
      }

      const assistantMessage = data?.message || data?.answer;

      if (!assistantMessage) {
        throw new Error("Backend did not return a chat message");
      }

      setMessages((currentMessages) => [
        ...currentMessages,
        { role: "assistant", content: assistantMessage },
      ]);
      refreshDocuments();
    } catch (requestError) {
      setError(requestError.message);
      setMessages((currentMessages) => [
        ...currentMessages,
        {
          role: "assistant",
          content: "I could not get an answer from the backend. Please try again.",
        },
      ]);
    } finally {
      setIsSending(false);
    }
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
                  onClick={(event) => handleDeleteDocument(event, doc.pdf_id, doc.filename)}
                >
                  {deletingId === doc.pdf_id ? "..." : "×"}
                </button>
              </div>
            );
          })}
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
                className={`message ${chatMessage.role}`}
                key={`${chatMessage.role}-${chatMessage.created_at || index}-${index}`}
              >
                {chatMessage.content}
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
            {error && <p className="chat-error">{error}</p>}
            <div ref={messagesEndRef} />
          </div>

          <form className="composer" onSubmit={handleSubmit}>
            <input
              type="text"
              value={input}
              placeholder="Ask anything about your PDF..."
              onChange={(event) => setInput(event.target.value)}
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
    </main>
  );
};

export default Chat;
