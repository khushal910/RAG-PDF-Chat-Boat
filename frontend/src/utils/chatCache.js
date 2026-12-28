import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";

const LEGACY_STORAGE_KEYS = [
  "rag_pdf_chats_list_v2",
  "rag_pdf_chat_details_v2",
  "rag_pdf_docs_cache_v1",
  "rag_pdf_chats_cache_v1",
];
const MAX_CACHED_CONVERSATIONS = 25;
const LIST_FRESH_MS = 20 * 1000;
const CHAT_FRESH_MS = 20 * 1000;

// Keep both chat list and message histories strictly in memory (never plaintext sessionStorage)
let chatsListMemoryCache = null; // { chats: Array, cachedAt: number }
let chatDetailsMemoryCache = new Map(); // Map<chatId, { chat, documents, messages, cachedAt }>
const inFlightChats = new Map(); // Map<chatId, Promise>

const purgeLegacySessionStorage = () => {
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
};

// Immediately clear any legacy persisted caches from previous versions
purgeLegacySessionStorage();

const pruneChatDetailsCache = () => {
  if (chatDetailsMemoryCache.size <= MAX_CACHED_CONVERSATIONS) return;
  const ordered = Array.from(chatDetailsMemoryCache.entries())
    .sort((a, b) => (b[1].cachedAt || 0) - (a[1].cachedAt || 0))
    .slice(0, MAX_CACHED_CONVERSATIONS);
  chatDetailsMemoryCache = new Map(ordered);
};

export const getCachedChatsList = () => {
  return chatsListMemoryCache ? chatsListMemoryCache.chats : null;
};

export const isChatsListCacheFresh = () => {
  if (!chatsListMemoryCache) return false;
  return Date.now() - chatsListMemoryCache.cachedAt < LIST_FRESH_MS;
};

export const setCachedChatsList = (chats) => {
  chatsListMemoryCache = {
    chats: Array.isArray(chats) ? chats : [],
    cachedAt: Date.now(),
  };
};

export const getCachedConversation = (chatId) => {
  if (!chatId) return null;
  return chatDetailsMemoryCache.get(chatId) || null;
};

export const isConversationCacheFresh = (chatId) => {
  const cached = getCachedConversation(chatId);
  if (!cached || typeof cached.cachedAt !== "number") return false;
  return Date.now() - cached.cachedAt < CHAT_FRESH_MS;
};

export const setCachedConversation = (chatId, chat, documents, messages) => {
  if (!chatId) return;
  chatDetailsMemoryCache.set(chatId, {
    chat: chat || null,
    documents: Array.isArray(documents) ? documents : [],
    messages: Array.isArray(messages) ? messages : [],
    cachedAt: Date.now(),
  });
  pruneChatDetailsCache();
};

export const updateCachedConversationChat = (chatId, patch) => {
  if (!chatId || !patch) return;
  const existing = chatDetailsMemoryCache.get(chatId);
  if (!existing) return;
  chatDetailsMemoryCache.set(chatId, {
    ...existing,
    chat: existing.chat ? { ...existing.chat, ...patch } : existing.chat,
  });
};

export const removeCachedConversation = (chatId) => {
  if (!chatId) return;
  chatDetailsMemoryCache.delete(chatId);
};

export const fetchConversationCached = (chatId, { force = false } = {}) => {
  const url = chatId ? API_ENDPOINTS.chatDetail(chatId) : "";
  if (!url) {
    return Promise.resolve({
      ok: false,
      status: 0,
      chat: null,
      documents: [],
      messages: [],
      error: "API URL is not configured.",
    });
  }

  if (!force && inFlightChats.has(chatId)) {
    return inFlightChats.get(chatId);
  }

  const requestPromise = (async () => {
    try {
      const response = await apiFetch(url);
      const data = await response.json().catch(() => null);

      if (response.status === 404) {
        removeCachedConversation(chatId);
        return {
          ok: false,
          status: 404,
          chat: null,
          documents: [],
          messages: [],
          error: "This chat was not found. Upload a new PDF or pick one from History.",
        };
      }

      if (response.status === 401) {
        return {
          ok: false,
          status: 401,
          chat: null,
          documents: [],
          messages: [],
          error: "Authentication required.",
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          chat: null,
          documents: [],
          messages: [],
          error: parseApiError(data, "Could not load conversation history."),
        };
      }

      const chat = data?.chat || null;
      const documents = Array.isArray(data?.documents) ? data.documents : [];
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      setCachedConversation(chatId, chat, documents, messages);

      return {
        ok: true,
        status: 200,
        chat,
        documents,
        messages,
        error: "",
      };
    } catch (requestError) {
      return {
        ok: false,
        status: 0,
        chat: null,
        documents: [],
        messages: [],
        error: requestError.message || "Could not load conversation history.",
      };
    } finally {
      inFlightChats.delete(chatId);
    }
  })();

  inFlightChats.set(chatId, requestPromise);
  return requestPromise;
};

export const preloadConversation = (chatId) => {
  if (!chatId || isConversationCacheFresh(chatId) || inFlightChats.has(chatId)) {
    return;
  }
  fetchConversationCached(chatId).catch(() => {
    // Silent background preload
  });
};

export const clearAllChatCache = () => {
  chatsListMemoryCache = null;
  chatDetailsMemoryCache = new Map();
  inFlightChats.clear();
  purgeLegacySessionStorage();
};
