import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";

const DOCS_CACHE_KEY = "rag_pdf_docs_cache_v1";
const CHATS_CACHE_KEY = "rag_pdf_chats_cache_v1";
const MAX_CACHED_CONVERSATIONS = 25;
const DOCS_FRESH_MS = 20 * 1000;
const CHAT_FRESH_MS = 20 * 1000;

let docsMemoryCache = null; // { documents: Array, cachedAt: number }
let chatsMemoryCache = null; // Map<pdfId, { document, messages, cachedAt }>
const inFlightConversations = new Map(); // Map<pdfId, Promise>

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

const ensureDocsCacheLoaded = () => {
  if (docsMemoryCache) return docsMemoryCache;
  const stored = readSessionJson(DOCS_CACHE_KEY);
  if (stored && Array.isArray(stored.documents) && typeof stored.cachedAt === "number") {
    docsMemoryCache = stored;
  }
  return docsMemoryCache;
};

const ensureChatsCacheLoaded = () => {
  if (chatsMemoryCache) return chatsMemoryCache;
  chatsMemoryCache = new Map();
  const stored = readSessionJson(CHATS_CACHE_KEY);
  if (stored && typeof stored === "object") {
    const entries = Object.entries(stored)
      .filter(([, val]) => val && Array.isArray(val.messages))
      .sort((a, b) => (b[1].cachedAt || 0) - (a[1].cachedAt || 0))
      .slice(0, MAX_CACHED_CONVERSATIONS);
    for (const [pdfId, value] of entries) {
      chatsMemoryCache.set(pdfId, value);
    }
  }
  return chatsMemoryCache;
};

const persistChatsCache = () => {
  if (!chatsMemoryCache) return;
  const ordered = Array.from(chatsMemoryCache.entries())
    .sort((a, b) => (b[1].cachedAt || 0) - (a[1].cachedAt || 0))
    .slice(0, MAX_CACHED_CONVERSATIONS);

  chatsMemoryCache = new Map(ordered);
  const obj = {};
  for (const [pdfId, value] of ordered) {
    obj[pdfId] = value;
  }
  writeSessionJson(CHATS_CACHE_KEY, obj);
};

export const getCachedDocuments = () => {
  const cache = ensureDocsCacheLoaded();
  return cache ? cache.documents : null;
};

export const isDocumentsCacheFresh = () => {
  const cache = ensureDocsCacheLoaded();
  if (!cache) return false;
  return Date.now() - cache.cachedAt < DOCS_FRESH_MS;
};

export const setCachedDocuments = (documents) => {
  docsMemoryCache = {
    documents: Array.isArray(documents) ? documents : [],
    cachedAt: Date.now(),
  };
  writeSessionJson(DOCS_CACHE_KEY, docsMemoryCache);
};

export const getCachedConversation = (pdfId) => {
  if (!pdfId) return null;
  const map = ensureChatsCacheLoaded();
  return map.get(pdfId) || null;
};

export const isConversationCacheFresh = (pdfId) => {
  const cached = getCachedConversation(pdfId);
  if (!cached || typeof cached.cachedAt !== "number") return false;
  return Date.now() - cached.cachedAt < CHAT_FRESH_MS;
};

export const setCachedConversation = (pdfId, document, messages) => {
  if (!pdfId) return;
  const map = ensureChatsCacheLoaded();
  map.set(pdfId, {
    document: document || null,
    messages: Array.isArray(messages) ? messages : [],
    cachedAt: Date.now(),
  });
  persistChatsCache();
};

export const updateCachedConversationDocument = (pdfId, patch) => {
  if (!pdfId || !patch) return;
  const map = ensureChatsCacheLoaded();
  const existing = map.get(pdfId);
  if (!existing) return;
  map.set(pdfId, {
    ...existing,
    document: existing.document ? { ...existing.document, ...patch } : existing.document,
    cachedAt: existing.cachedAt,
  });
  persistChatsCache();
};

export const removeCachedConversation = (pdfId) => {
  if (!pdfId) return;
  const map = ensureChatsCacheLoaded();
  if (map.delete(pdfId)) {
    persistChatsCache();
  }
};

export const fetchConversationCached = (pdfId, { force = false } = {}) => {
  const url = pdfId ? API_ENDPOINTS.pdfDetail(pdfId) : "";
  if (!url) {
    return Promise.resolve({
      ok: false,
      status: 0,
      document: null,
      messages: [],
      error: "API URL is not configured.",
    });
  }

  if (!force && inFlightConversations.has(pdfId)) {
    return inFlightConversations.get(pdfId);
  }

  const requestPromise = (async () => {
    try {
      const response = await apiFetch(url);
      const data = await response.json().catch(() => null);

      if (response.status === 404) {
        removeCachedConversation(pdfId);
        return {
          ok: false,
          status: 404,
          document: null,
          messages: [],
          error: "This PDF was not found. Upload a new PDF or pick one from History.",
        };
      }

      if (response.status === 401) {
        return {
          ok: false,
          status: 401,
          document: null,
          messages: [],
          error: "Authentication required.",
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          document: null,
          messages: [],
          error: parseApiError(data, "Could not load conversation history."),
        };
      }

      const document = data?.document || null;
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      setCachedConversation(pdfId, document, messages);

      return {
        ok: true,
        status: 200,
        document,
        messages,
        error: "",
      };
    } catch (requestError) {
      return {
        ok: false,
        status: 0,
        document: null,
        messages: [],
        error: requestError.message || "Could not load conversation history.",
      };
    } finally {
      inFlightConversations.delete(pdfId);
    }
  })();

  inFlightConversations.set(pdfId, requestPromise);
  return requestPromise;
};

export const preloadConversation = (pdfId) => {
  if (!pdfId || isConversationCacheFresh(pdfId) || inFlightConversations.has(pdfId)) {
    return;
  }
  fetchConversationCached(pdfId).catch(() => {
    // Silent background preload
  });
};

export const clearAllChatCache = () => {
  docsMemoryCache = null;
  chatsMemoryCache = new Map();
  inFlightConversations.clear();
  try {
    window.sessionStorage.removeItem(DOCS_CACHE_KEY);
    window.sessionStorage.removeItem(CHATS_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
};
