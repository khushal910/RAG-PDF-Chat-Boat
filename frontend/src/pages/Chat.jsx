import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import ChatPdfsDrawer from "../components/ChatPdfsDrawer.jsx";
import HistorySidebar from "../components/HistorySidebar.jsx";
import MarkdownMessage from "../components/MarkdownMessage.jsx";
import PdfViewerModal from "../components/PdfViewerModal.jsx";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import useChats from "../hooks/useChats.js";
import {
  fetchConversationCached,
  getCachedConversation,
  isConversationCacheFresh,
  preloadConversation,
  setCachedConversation,
} from "../utils/chatCache.js";
import { uploadFilesConcurrently } from "../utils/parallelUpload.js";

const WELCOME_MESSAGE = {
  role: "assistant",
  content:
    "Your PDF workspace is ready. Ask a question across your attached PDFs — or open **PDFs** above to add more documents.",
  sources: [],
};

const STARTER_PROMPTS = [
  "Summarize the main points across the attached PDFs.",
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

const formatSourceLabel = (src, showFilename) => {
  if (showFilename && src.filename) {
    const shortName =
      src.filename.length > 26 ? `${src.filename.slice(0, 23)}…` : src.filename;
    return `${shortName} · p. ${src.page}`;
  }
  return `p. ${src.page}`;
};

const Chat = () => {
  const { pdf_id: routeChatId } = useParams();
  const chatId = routeChatId || "";
  const location = useLocation();
  const navigate = useNavigate();
  const hasChatId = Boolean(chatId);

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

  const [input, setInput] = useState("");
  const [chatState, setChatState] = useState(() => {
    const cached = chatId ? getCachedConversation(chatId) : null;
    if (cached) {
      return {
        chatId,
        chat: cached.chat,
        documents: cached.documents,
        messages: cached.messages.length > 0 ? cached.messages : [WELCOME_MESSAGE],
      };
    }
    return { chatId: "", chat: null, documents: [], messages: [WELCOME_MESSAGE] };
  });
  const [loadingChatId, setLoadingChatId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [viewerPdf, setViewerPdf] = useState(null);
  const [uploadQueue, setUploadQueue] = useState({ chatId: "", items: [], done: true });
  const [copiedKey, setCopiedKey] = useState("");
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [sendingChatId, setSendingChatId] = useState("");
  const [failedState, setFailedState] = useState({ chatId: "", prompt: "" });
  const [errorState, setErrorState] = useState({ chatId: "", message: "" });
  const [missingChatId, setMissingChatId] = useState("");

  // Derive active view synchronously from live state or temporary browser cache (0ms switch)
  const cachedForRoute = hasChatId ? getCachedConversation(chatId) : null;
  const isStateSynced = hasChatId && chatState.chatId === chatId;

  const messages = useMemo(() => {
    if (isStateSynced) return chatState.messages;
    if (cachedForRoute && cachedForRoute.messages.length > 0) return cachedForRoute.messages;
    return [WELCOME_MESSAGE];
  }, [isStateSynced, chatState.messages, cachedForRoute]);

  const currentChat = isStateSynced ? chatState.chat : cachedForRoute?.chat || null;
  const attachedDocuments = useMemo(
    () => (isStateSynced ? chatState.documents : cachedForRoute?.documents || []),
    [isStateSynced, chatState.documents, cachedForRoute],
  );
  const isLoadingChat = hasChatId && loadingChatId === chatId && !isStateSynced && !cachedForRoute;
  const chatMissing = hasChatId && missingChatId === chatId;
  const isUploadingPending = uploadQueue.chatId === chatId && !uploadQueue.done;
  const activeUploadItems = uploadQueue.chatId === chatId ? uploadQueue.items : [];
  const hasNoAttachedPdfs =
    hasChatId &&
    !isLoadingChat &&
    !chatMissing &&
    !isUploadingPending &&
    attachedDocuments.length === 0 &&
    (isStateSynced || Boolean(cachedForRoute));
  const error = hasChatId && errorState.chatId === chatId ? errorState.message : "";
  const isSending = hasChatId && sendingChatId === chatId;
  const failedPrompt = failedState.chatId === chatId ? failedState.prompt : "";
  const hasUserMessages = messages.some((msg) => msg.role === "user");
  const displayedChat = hasChatId
    ? currentChat?.chat_id === chatId
      ? currentChat
      : chats.find((item) => item.chat_id === chatId) || null
    : null;

  const setError = (message) => {
    setErrorState({ chatId: chatId || "", message: message || "" });
  };

  const messagesEndRef = useRef(null);
  const chatAbortRef = useRef(null);
  const activeChatIdRef = useRef(chatId);
  const startedUploadChatIdsRef = useRef(new Set());

  useEffect(() => {
    const pendingFiles = location.state?.pendingFiles;
    if (!hasChatId || !Array.isArray(pendingFiles) || pendingFiles.length === 0) {
      return;
    }
    if (startedUploadChatIdsRef.current.has(chatId)) {
      return;
    }
    startedUploadChatIdsRef.current.add(chatId);
    const targetChatId = chatId;

    // Clear route state immediately so refreshing the page does not re-upload files
    navigate(`/chat/${targetChatId}`, { replace: true, state: null });

    uploadFilesConcurrently({
      chatId: targetChatId,
      files: pendingFiles,
      concurrency: 2,
      onProgress: (statuses) => {
        setUploadQueue({ chatId: targetChatId, items: statuses, done: false });
      },
      onFileComplete: (updatedChat, updatedDocs) => {
        const cached = getCachedConversation(targetChatId);
        const existingMsgs = cached?.messages || [];
        setCachedConversation(targetChatId, updatedChat, updatedDocs, existingMsgs);
        upsertChatInList(updatedChat);
        if (activeChatIdRef.current === targetChatId) {
          setChatState((prev) => ({
            chatId: targetChatId,
            chat: updatedChat,
            documents: updatedDocs,
            messages: prev.chatId === targetChatId ? prev.messages : [WELCOME_MESSAGE],
          }));
        }
      },
    }).then((finalStatuses) => {
      setUploadQueue({ chatId: targetChatId, items: finalStatuses, done: true });
    });
  }, [hasChatId, chatId, location.state, navigate, upsertChatInList]);

  useEffect(() => {
    activeChatIdRef.current = chatId;
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
  }, [chatId]);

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
    if (!hasChatId || !API_ENDPOINTS.chatDetail(chatId)) {
      return;
    }

    const requestChatId = chatId;
    const cached = getCachedConversation(requestChatId);
    const shouldSkipNetwork = cached && isConversationCacheFresh(requestChatId);
    let cancelled = false;

    const loadConversation = async () => {
      if (shouldSkipNetwork) {
        setChatState({
          chatId: requestChatId,
          chat: cached.chat,
          documents: cached.documents,
          messages: cached.messages.length > 0 ? cached.messages : [WELCOME_MESSAGE],
        });
        setErrorState({ chatId: "", message: "" });
        setMissingChatId("");
        return;
      }

      if (!cached) {
        setLoadingChatId(requestChatId);
      }

      const result = await fetchConversationCached(requestChatId);

      if (cancelled || activeChatIdRef.current !== requestChatId) {
        return;
      }

      setLoadingChatId((current) => (current === requestChatId ? "" : current));

      if (result.status === 401) {
        navigate("/login", { replace: true, state: { from: `/chat/${requestChatId}` } });
        return;
      }

      if (result.status === 404) {
        setMissingChatId(requestChatId);
        setChatState({
          chatId: requestChatId,
          chat: null,
          documents: [],
          messages: [WELCOME_MESSAGE],
        });
        setErrorState({ chatId: requestChatId, message: result.error });
        return;
      }

      if (!result.ok) {
        if (!cached) {
          setErrorState({
            chatId: requestChatId,
            message: result.error || "Could not load conversation history.",
          });
        }
        return;
      }

      setMissingChatId("");
      setErrorState({ chatId: "", message: "" });
      setChatState({
        chatId: requestChatId,
        chat: result.chat,
        documents: result.documents,
        messages: result.messages.length > 0 ? result.messages : [WELCOME_MESSAGE],
      });
    };

    loadConversation();

    return () => {
      cancelled = true;
    };
  }, [hasChatId, chatId, navigate]);

  const handleRename = async (targetChatId, newTitle) => {
    const result = await renameChat(targetChatId, newTitle);
    if (result.ok && targetChatId === chatId && result.chat) {
      setChatState((prev) =>
        prev.chatId === targetChatId ? { ...prev, chat: result.chat } : prev,
      );
    }
    return result;
  };

  const handlePdfsUpdated = (updatedChat, updatedDocs) => {
    if (!updatedChat) return;
    const persistable = messages.filter((msg) => msg !== WELCOME_MESSAGE);
    setChatState({
      chatId: updatedChat.chat_id,
      chat: updatedChat,
      documents: updatedDocs,
      messages,
    });
    setCachedConversation(updatedChat.chat_id, updatedChat, updatedDocs, persistable);
    upsertChatInList(updatedChat);
  };

  const confirmDeleteChat = async () => {
    if (!deleteTarget || deletingId) return;

    const { chat_id: targetChatId } = deleteTarget;
    const result = await deleteChat(targetChatId);

    if (!result.ok) {
      setError(result.error || "Could not delete chat.");
      setDeleteTarget(null);
      return;
    }

    setDeleteTarget(null);
    if (targetChatId === chatId) {
      if (result.remaining.length > 0) {
        navigate(`/chat/${result.remaining[0].chat_id}`);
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
    if (!message || isSending || chatMissing || hasNoAttachedPdfs) return;

    if (!hasChatId) {
      setError("Select a chat from History or upload PDFs first.");
      return;
    }

    const chatApi = API_ENDPOINTS.chat;
    if (!chatApi) {
      setError("API URL is not configured. Set VITE_API_BASE_URL in your environment.");
      return;
    }

    const requestChatId = chatId;
    const baseMessages =
      chatState.chatId === requestChatId
        ? chatState.messages
        : cachedForRoute && cachedForRoute.messages.length > 0
          ? cachedForRoute.messages
          : [WELCOME_MESSAGE];
    const baseChat =
      chatState.chatId === requestChatId
        ? chatState.chat
        : cachedForRoute?.chat || displayedChat;
    const baseDocs =
      chatState.chatId === requestChatId
        ? chatState.documents
        : cachedForRoute?.documents || [];

    const controller = new AbortController();
    chatAbortRef.current = controller;

    setInput("");
    setError("");
    setFailedState({ chatId: "", prompt: "" });
    setSendingChatId(requestChatId);

    const optimisticMessages = appendUserMessage
      ? [
          ...baseMessages,
          { role: "user", content: message, sources: [], created_at: new Date().toISOString() },
        ]
      : baseMessages;

    if (appendUserMessage) {
      setChatState({
        chatId: requestChatId,
        chat: baseChat,
        documents: baseDocs,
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
          chat_id: requestChatId,
          message,
        }),
      });

      if (controller.signal.aborted || activeChatIdRef.current !== requestChatId) {
        return;
      }

      const data = await response.json().catch(() => null);

      if (response.status === 401) {
        navigate("/login", { replace: true, state: { from: `/chat/${requestChatId}` } });
        return;
      }

      if (response.status === 404) {
        setMissingChatId(requestChatId);
        fetchChats();
        throw new Error(parseApiError(data, "This chat was deleted. Please pick another chat."));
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
      const updatedChat = baseChat
        ? { ...baseChat, message_count: (baseChat.message_count || 0) + 2 }
        : null;

      setChatState({
        chatId: requestChatId,
        chat: updatedChat,
        documents: baseDocs,
        messages: updatedMessages,
      });
      const persistable = updatedMessages.filter((msg) => msg !== WELCOME_MESSAGE);
      setCachedConversation(requestChatId, updatedChat, baseDocs, persistable);
      fetchChats();
    } catch (requestError) {
      if (requestError.name === "AbortError" || activeChatIdRef.current !== requestChatId) {
        return;
      }
      setError(requestError.message || "Could not get an answer from the backend.");
      setFailedState({ chatId: requestChatId, prompt: message });
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
      }
      if (activeChatIdRef.current === requestChatId) {
        setSendingChatId((current) => (current === requestChatId ? "" : current));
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

  const statusText = !hasChatId
    ? "History"
    : isSending
      ? "Thinking"
      : isUploadingPending && attachedDocuments.length === 0
        ? "Indexing"
        : isLoadingChat
          ? "Loading"
          : chatMissing
            ? "Missing"
            : hasNoAttachedPdfs
              ? "No PDFs"
              : "Ready";

  const statusVariant = !hasChatId
    ? "neutral"
    : isSending || (isUploadingPending && attachedDocuments.length === 0)
      ? "thinking"
      : isLoadingChat
        ? "neutral"
        : chatMissing || hasNoAttachedPdfs
          ? "error"
          : "ready";

  const headerMetaParts = [];
  if (hasChatId && displayedChat) {
    const pdfCount = attachedDocuments.length || displayedChat.pdf_count || 0;
    headerMetaParts.push(`${pdfCount} ${pdfCount === 1 ? "PDF" : "PDFs"}`);
    if (displayedChat.page_count) {
      headerMetaParts.push(
        `${displayedChat.page_count} ${displayedChat.page_count === 1 ? "page" : "pages"}`,
      );
    }
    const sizeText = formatBytes(displayedChat.size_bytes);
    if (sizeText) headerMetaParts.push(sizeText);
    if (displayedChat.message_count > 0) {
      headerMetaParts.push(
        `${displayedChat.message_count} ${displayedChat.message_count === 1 ? "message" : "messages"}`,
      );
    }
  }

  const showFilenameInSources = attachedDocuments.length > 1;

  return (
    <main className={`chat-shell ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <HistorySidebar
        chats={chats}
        activeChatId={chatId}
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
              <p className="eyebrow">{hasChatId ? "Multi-PDF Chat" : "Workspace History"}</p>
              <h2 title={hasChatId ? displayedChat?.title || "Loading chat..." : "Your chats"}>
                {hasChatId
                  ? displayedChat?.title || (isLoadingChat ? "Loading chat..." : "Conversation")
                  : "Pick a conversation"}
              </h2>
              {headerMetaParts.length > 0 && (
                <p className="chat-meta-line">{headerMetaParts.join(" · ")}</p>
              )}
            </div>
          </div>

          <div className="chat-header-actions">
            {hasChatId && !chatMissing && (
              <ChatPdfsDrawer
                chatId={chatId}
                attachedDocuments={attachedDocuments}
                onUpdated={handlePdfsUpdated}
                onViewPdf={(doc) =>
                  setViewerPdf({ pdf_id: doc.pdf_id, filename: doc.filename, page: 1 })
                }
                disabled={isLoadingChat}
              />
            )}
            <span className={`status-pill ${statusVariant}`}>{statusText}</span>
          </div>
        </header>

        {!hasChatId ? (
          <div className="workspace-empty-state">
            <div className="workspace-empty-card">
              <div className="empty-icon-circle large" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <h3>{chats.length > 0 ? "Continue a conversation" : "Start your first PDF chat"}</h3>
              <p className="lead">
                {chats.length > 0
                  ? "Select a conversation from History, or upload one or more PDFs together to start a new multi-PDF chat."
                  : "Upload one or more PDFs to index them securely, ask questions across all of them, and keep every chat saved."}
              </p>

              <div className="action-row centered">
                <button type="button" className="button" onClick={() => navigate("/get-pdf")}>
                  Upload PDFs
                </button>
                {chats.length > 0 && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => navigate(`/chat/${chats[0].chat_id}`)}
                  >
                    Open Latest Chat
                  </button>
                )}
              </div>

              {chats.length > 0 && (
                <div className="recent-grid">
                  {chats.slice(0, 4).map((chat) => (
                    <button
                      type="button"
                      key={chat.chat_id}
                      className="recent-card"
                      onMouseEnter={() => preloadConversation(chat.chat_id)}
                      onFocus={() => preloadConversation(chat.chat_id)}
                      onClick={() => navigate(`/chat/${chat.chat_id}`)}
                    >
                      <strong title={chat.title}>{chat.title}</strong>
                      <span>
                        {chat.pdf_count || 0} {chat.pdf_count === 1 ? "PDF" : "PDFs"}
                        {chat.last_message ? ` · ${chat.last_message}` : " · Ready to chat"}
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
              {activeUploadItems.length > 0 && (
                <div className="inline-upload-banner" role="status" aria-live="polite">
                  <div className="inline-upload-header">
                    <strong>
                      {isUploadingPending
                        ? "Indexing uploaded PDFs in parallel..."
                        : "Upload complete"}
                    </strong>
                    {!isUploadingPending && (
                      <button
                        type="button"
                        className="account-link-button"
                        onClick={() => setUploadQueue({ chatId: "", items: [], done: true })}
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                  <div className="upload-results-list">
                    {activeUploadItems.map((item, idx) => (
                      <div
                        key={`${item.filename}-${idx}`}
                        className={`upload-result-row ${
                          item.status === "duplicate"
                            ? "attached"
                            : item.status === "uploading" || item.status === "queued"
                              ? "pending"
                              : item.status
                        }`}
                      >
                        <strong title={item.filename}>{item.filename}</strong>
                        <span>
                          {item.status === "uploaded"
                            ? "Ready"
                            : item.status === "duplicate"
                              ? "Reused (no re-embed)"
                              : item.status === "uploading"
                                ? "Indexing..."
                                : item.status === "queued"
                                  ? "Queued"
                                  : item.error || "Failed"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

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
                          <div className="source-chips" aria-label="Cited sources">
                            {chatMessage.sources.map((src, srcIdx) => {
                              const targetPdfId = src.pdf_id || attachedDocuments[0]?.pdf_id || "";
                              const targetFilename =
                                src.filename ||
                                attachedDocuments.find((d) => d.pdf_id === targetPdfId)?.filename ||
                                "Document.pdf";
                              return (
                                <button
                                  type="button"
                                  className="source-chip clickable"
                                  key={`${src.pdf_id || "p"}-${src.page}-${srcIdx}`}
                                  title={`Open ${targetFilename} at page ${src.page}`}
                                  onClick={() => {
                                    if (targetPdfId) {
                                      setViewerPdf({
                                        pdf_id: targetPdfId,
                                        filename: targetFilename,
                                        page: src.page,
                                      });
                                    }
                                  }}
                                >
                                  {formatSourceLabel(src, showFilenameInSources)}
                                </button>
                              );
                            })}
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

              {hasNoAttachedPdfs && (
                <div className="no-pdfs-banner" role="status">
                  No PDFs are currently in this chat. Click <strong>PDFs (0)</strong> at the top
                  right to upload documents to this conversation.
                </div>
              )}

              {!isLoadingChat &&
                !isSending &&
                !hasUserMessages &&
                !chatMissing &&
                !hasNoAttachedPdfs && (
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
                  Searching {attachedDocuments.length}{" "}
                  {attachedDocuments.length === 1 ? "PDF" : "PDFs"}...
                </div>
              )}
              {error && (
                <div className="inline-error-row" role="alert">
                  <p className="chat-error">{error}</p>
                  {failedPrompt && !chatMissing && !hasNoAttachedPdfs && (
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
                placeholder={
                  hasNoAttachedPdfs
                    ? "Add a PDF from the PDFs button above to start chatting..."
                    : attachedDocuments.length > 1
                      ? `Ask across all ${attachedDocuments.length} attached PDFs...`
                      : "Ask anything about your PDF..."
                }
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleInputKeyDown}
                disabled={isSending || isLoadingChat || chatMissing || hasNoAttachedPdfs}
              />
              <button
                className="button"
                type="submit"
                disabled={
                  isSending ||
                  isLoadingChat ||
                  chatMissing ||
                  hasNoAttachedPdfs ||
                  !input.trim()
                }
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

      {viewerPdf && hasChatId && (
        <PdfViewerModal
          chatId={chatId}
          pdf={viewerPdf}
          onClose={() => setViewerPdf(null)}
        />
      )}
    </main>
  );
};

export default Chat;
