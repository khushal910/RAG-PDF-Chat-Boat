const rawBaseUrl = (import.meta.env.VITE_API_BASE_URL || "").trim().replace(/\/+$/, "");
const rawUploadApi = (import.meta.env.VITE_UPLOAD_API || "").trim();
const rawChatApi = (import.meta.env.VITE_CHAT_API || "").trim();

const deriveBaseFromLegacy = (legacyUrl) => {
  if (!legacyUrl) return "";
  return legacyUrl.replace(/\/api\/(upload|chat)\/?$/i, "").replace(/\/+$/, "");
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

const REFRESH_STORAGE_KEY = "rag_pdf_refresh_token";

// Keep short-lived access token in memory; persist rotating 7-day refresh token as fallback
// for browsers that block cross-site HttpOnly cookies between Vercel and Render.
let accessTokenMemory = null;
let authExpiredHandler = null;
let refreshPromise = null;

export const getAccessToken = () => accessTokenMemory;

export const getRefreshToken = () => {
  try {
    return window.localStorage.getItem(REFRESH_STORAGE_KEY) || null;
  } catch {
    return null;
  }
};

export const setAuthTokens = (accessToken, refreshToken) => {
  if (typeof accessToken === "string" && accessToken.trim()) {
    accessTokenMemory = accessToken.trim();
  }
  if (typeof refreshToken === "string" && refreshToken.trim()) {
    try {
      window.localStorage.setItem(REFRESH_STORAGE_KEY, refreshToken.trim());
    } catch {
      // Storage may be unavailable in restricted browsing modes
    }
  }
};

export const clearAuthTokens = () => {
  accessTokenMemory = null;
  try {
    window.localStorage.removeItem(REFRESH_STORAGE_KEY);
  } catch {
    // Ignore storage errors on clear
  }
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

  // Single-flight refresh prevents concurrent 401s from racing on rotating refresh tokens
  if (!refreshPromise) {
    const storedRefreshToken = getRefreshToken();
    const headers = new Headers({ "X-Requested-With": "fetch" });
    const fetchOptions = {
      method: "POST",
      credentials: "include",
      headers,
    };

    if (storedRefreshToken) {
      headers.set("Content-Type", "application/json");
      fetchOptions.body = JSON.stringify({ refresh_token: storedRefreshToken });
    }

    refreshPromise = fetch(API_ENDPOINTS.auth.refresh, fetchOptions)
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
        setAuthTokens(data.access_token, data.refresh_token);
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
