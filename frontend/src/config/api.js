const isLocalHostname = (hostname) =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";

const validateApiUrl = (rawUrl) => {
  const trimmed = (rawUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return trimmed;
    }
    if (parsed.protocol === "http:" && (import.meta.env.DEV || isLocalHostname(parsed.hostname))) {
      return trimmed;
    }
    if (import.meta.env.DEV) {
      console.warn(`Blocked insecure non-HTTPS API URL: ${trimmed}`);
    }
    return "";
  } catch {
    if (import.meta.env.DEV) {
      console.warn(`Blocked malformed API URL: ${trimmed}`);
    }
    return "";
  }
};

const rawBaseUrl = validateApiUrl(import.meta.env.VITE_API_BASE_URL);
const rawUploadApi = validateApiUrl(import.meta.env.VITE_UPLOAD_API);
const rawChatApi = validateApiUrl(import.meta.env.VITE_CHAT_API);

const deriveBaseFromLegacy = (legacyUrl) => {
  if (!legacyUrl) return "";
  return validateApiUrl(legacyUrl.replace(/\/api\/(upload|chat)\/?$/i, ""));
};

const apiBaseUrl =
  rawBaseUrl ||
  deriveBaseFromLegacy(rawUploadApi) ||
  deriveBaseFromLegacy(rawChatApi) ||
  (import.meta.env.DEV ? "http://localhost:8000" : "");

export const API_ENDPOINTS = {
  upload: rawUploadApi || (apiBaseUrl ? `${apiBaseUrl}/api/upload` : ""),
  chat: rawChatApi || (apiBaseUrl ? `${apiBaseUrl}/api/chat` : ""),
  pdfs: apiBaseUrl ? `${apiBaseUrl}/api/pdfs` : "",
  pdfDetail: (pdfId) => (apiBaseUrl ? `${apiBaseUrl}/api/pdfs/${encodeURIComponent(pdfId)}` : ""),
  pdfMessages: (pdfId) =>
    apiBaseUrl ? `${apiBaseUrl}/api/pdfs/${encodeURIComponent(pdfId)}/messages` : "",
  chats: apiBaseUrl ? `${apiBaseUrl}/api/chats` : "",
  chatsUpload: apiBaseUrl ? `${apiBaseUrl}/api/chats/upload` : "",
  chatDetail: (chatId) =>
    apiBaseUrl ? `${apiBaseUrl}/api/chats/${encodeURIComponent(chatId)}` : "",
  chatPdfs: (chatId) =>
    apiBaseUrl ? `${apiBaseUrl}/api/chats/${encodeURIComponent(chatId)}/pdfs` : "",
  chatAvailablePdfs: (chatId, query = "") => {
    if (!apiBaseUrl) return "";
    const base = `${apiBaseUrl}/api/chats/${encodeURIComponent(chatId)}/available-pdfs`;
    const trimmed = (query || "").trim();
    return trimmed ? `${base}?q=${encodeURIComponent(trimmed)}` : base;
  },
  chatPdfsAttach: (chatId) =>
    apiBaseUrl ? `${apiBaseUrl}/api/chats/${encodeURIComponent(chatId)}/pdfs/attach` : "",
  chatPdfItem: (chatId, pdfId) =>
    apiBaseUrl
      ? `${apiBaseUrl}/api/chats/${encodeURIComponent(chatId)}/pdfs/${encodeURIComponent(pdfId)}`
      : "",
  chatPdfFile: (chatId, pdfId) =>
    apiBaseUrl
      ? `${apiBaseUrl}/api/chats/${encodeURIComponent(chatId)}/pdfs/${encodeURIComponent(pdfId)}/file`
      : "",
  auth: {
    register: apiBaseUrl ? `${apiBaseUrl}/api/auth/register` : "",
    login: apiBaseUrl ? `${apiBaseUrl}/api/auth/login` : "",
    refresh: apiBaseUrl ? `${apiBaseUrl}/api/auth/refresh` : "",
    logout: apiBaseUrl ? `${apiBaseUrl}/api/auth/logout` : "",
    logoutAll: apiBaseUrl ? `${apiBaseUrl}/api/auth/logout-all` : "",
    me: apiBaseUrl ? `${apiBaseUrl}/api/auth/me` : "",
    forgotPassword: apiBaseUrl ? `${apiBaseUrl}/api/auth/forgot-password` : "",
    verifyResetOtp: apiBaseUrl ? `${apiBaseUrl}/api/auth/verify-reset-otp` : "",
    resetPassword: apiBaseUrl ? `${apiBaseUrl}/api/auth/reset-password` : "",
  },
};

export const MAX_UPLOAD_SIZE_MB = 15;
export const MAX_PDFS_PER_CHAT = 10;
export const isApiConfigured = Boolean(apiBaseUrl || (rawUploadApi && rawChatApi));

const LEGACY_REFRESH_STORAGE_KEY = "rag_pdf_refresh_token";

// Keep short-lived access token strictly in memory; rely on HttpOnly; Secure refresh cookies.
let accessTokenMemory = null;
let authExpiredHandler = null;
let refreshPromise = null;

const removeLegacyRefreshToken = () => {
  try {
    window.localStorage.removeItem(LEGACY_REFRESH_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted browsing modes
  }
};

// Actively remove any legacy refresh token persisted by older versions
removeLegacyRefreshToken();

export const getAccessToken = () => accessTokenMemory;

export const setAuthTokens = (accessToken) => {
  if (typeof accessToken === "string" && accessToken.trim()) {
    accessTokenMemory = accessToken.trim();
  }
  removeLegacyRefreshToken();
};

export const clearAuthTokens = () => {
  accessTokenMemory = null;
  removeLegacyRefreshToken();
};

export const setAuthExpiredHandler = (handler) => {
  authExpiredHandler = handler;
};

const buildRequestHeaders = (method, headers) => {
  const nextHeaders = new Headers(headers || {});
  const upperMethod = (method || "GET").toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD" && upperMethod !== "OPTIONS") {
    nextHeaders.set("X-Requested-With", "fetch");
  }
  if (accessTokenMemory && !nextHeaders.has("Authorization")) {
    nextHeaders.set("Authorization", `Bearer ${accessTokenMemory}`);
  }
  return nextHeaders;
};

export const refreshSession = async () => {
  if (!API_ENDPOINTS.auth.refresh) {
    return { user: null, unauthorized: false };
  }

  // Single-flight refresh prevents concurrent 401s from racing on rotating refresh cookies
  if (!refreshPromise) {
    refreshPromise = fetch(API_ENDPOINTS.auth.refresh, {
      method: "POST",
      credentials: "include",
      headers: new Headers({ "X-Requested-With": "fetch" }),
    })
      .then(async (response) => {
        if (response.status === 401) {
          clearAuthTokens();
          return { user: null, unauthorized: true };
        }
        if (!response.ok) {
          return { user: null, unauthorized: false };
        }
        const data = await response.json().catch(() => null);
        if (!data?.user) {
          return { user: null, unauthorized: false };
        }
        setAuthTokens(data.access_token);
        return { user: data.user, unauthorized: false };
      })
      .catch(() => ({ user: null, unauthorized: false }))
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};

export const apiFetch = async (url, options = {}) => {
  const { skipAuthRefresh = false, method = "GET", headers, ...rest } = options;

  let response = await fetch(url, {
    ...rest,
    method,
    credentials: "include",
    headers: buildRequestHeaders(method, headers),
  });

  if (response.status === 401 && !skipAuthRefresh) {
    const { user: refreshedUser, unauthorized } = await refreshSession();
    if (refreshedUser) {
      response = await fetch(url, {
        ...rest,
        method,
        credentials: "include",
        headers: buildRequestHeaders(method, headers),
      });
    } else if (unauthorized && authExpiredHandler) {
      authExpiredHandler();
    }
  }

  return response;
};

export const parseApiError = (data, fallback = "Something went wrong. Please try again.") => {
  if (!data) return fallback;
  if (Array.isArray(data.detail)) {
    return data.detail.map((entry) => entry.msg).filter(Boolean).join(", ") || fallback;
  }
  return data.detail || data.message || fallback;
};
