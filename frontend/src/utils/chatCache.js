import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";

const CHATS_LIST_CACHE_KEY = "rag_pdf_chats_list_v2";
const CHAT_DETAILS_CACHE_KEY = "rag_pdf_chat_details_v2";
const MAX_CACHED_CONVERSATIONS = 25;
const LIST_FRESH_MS = 20 * 1000;
const CHAT_FRESH_MS = 20 * 1000;

let chatsListMemoryCache = null; // { chats: Array, cachedAt: number }
let chatDetailsMemoryCache = null; // Map<chatId, { chat, documents, messages, cachedAt }>
const inFlightChats = new Map(); // Map<chatId, Promise>

const readSessionJson = (key) => {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeSessionJson = (key, value) => {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or restricted storage errors
  }
};

const ensureChatsListCacheLoaded = () => {
  if (chatsListMemoryCache) return chatsListMemoryCache;
  const stored = readSessionJson(CHATS_LIST_CACHE_KEY);
  if (stored && Array.isArray(stored.chats) && typeof stored.cachedAt === "number") {
    chatsListMemoryCache = stored;
  }
  return chatsListMemoryCache;
};

const ensureChatDetailsCacheLoaded = () => {
  if (chatDetailsMemoryCache) return chatDetailsMemoryCache;
  chatDetailsMemoryCache = new Map();
  const stored = readSessionJson(CHAT_DETAILS_CACHE_KEY);
  if (stored && typeof stored === "object") {
    const entries = Object.entries(stored)
      .filter(([, val]) => val && Array.isArray(val.messages))
      .sort((a, b) => (b[1].cachedAt || 0) - (a[1].cachedAt || 0))
      .slice(0, MAX_CACHED_CONVERSATIONS);
    for (const [chatId, value] of entries) {
      chatDetailsMemoryCache.set(chatId, value);
    }
  }
  return chatDetailsMemoryCache;
};

const persistChatDetailsCache = () => {
  if (!chatDetailsMemoryCache) return;
  const ordered = Array.from(chatDetailsMemoryCache.entries())
    .sort((a, b) => (b[1].cachedAt || 0) - (a[1].cachedAt || 0))
    .slice(0, MAX_CACHED_CONVERSATIONS);

  chatDetailsMemoryCache = new Map(ordered);
  const obj = {};
  for (const [chatId, value] of ordered) {
    obj[chatId] = value;
  }
  writeSessionJson(CHAT_DETAILS_CACHE_KEY, obj);
};

export const getCachedChatsList = () => {
  const cache = ensureChatsListCacheLoaded();
  return cache ? cache.chats : null;
};

export const isChatsListCacheFresh = () => {
  const cache = ensureChatsListCacheLoaded();
  if (!cache) return false;
  return Date.now() - cache.cachedAt < LIST_FRESH_MS;
};

export const setCachedChatsList = (chats) => {
  chatsListMemoryCache = {
    chats: Array.isArray(chats) ? chats : [],
    cachedAt: Date.now(),
  };
  writeSessionJson(CHATS_LIST_CACHE_KEY, chatsListMemoryCache);
};

export const getCachedConversation = (chatId) => {
  if (!chatId) return null;
  const map = ensureChatDetailsCacheLoaded();
  return map.get(chatId) || null;
};

export const isConversationCacheFresh = (chatId) => {
  const cached = getCachedConversation(chatId);
  if (!cached || typeof cached.cachedAt !== "number") return false;
  return Date.now() - cached.cachedAt < CHAT_FRESH_MS;
};

export const setCachedConversation = (chatId, chat, documents, messages) => {
  if (!chatId) return;
  const map = ensureChatDetailsCacheLoaded();
  map.set(chatId, {
    chat: chat || null,
    documents: Array.isArray(documents) ? documents : [],
    messages: Array.isArray(messages) ? messages : [],
    cachedAt: Date.now(),
  });
  persistChatDetailsCache();
};

export const updateCachedConversationChat = (chatId, patch) => {
  if (!chatId || !patch) return;
  const map = ensureChatDetailsCacheLoaded();
  const existing = map.get(chatId);
  if (!existing) return;
  map.set(chatId, {
    ...existing,
    chat: existing.chat ? { ...existing.chat, ...patch } : existing.chat,
  });
  persistChatDetailsCache();
};

export const removeCachedConversation = (chatId) => {
  if (!chatId) return;
  const map = ensureChatDetailsCacheLoaded();
  if (map.delete(chatId)) {
    persistChatDetailsCache();
  }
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
  try {
    window.sessionStorage.removeItem(CHATS_LIST_CACHE_KEY);
    window.sessionStorage.removeItem(CHAT_DETAILS_CACHE_KEY);
    // Clean legacy v1 keys if present
    window.sessionStorage.removeItem("rag_pdf_docs_cache_v1");
    window.sessionStorage.removeItem("rag_pdf_chats_cache_v1");
  } catch {
    // Ignore storage errors
  }
};
