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
  auth: {
    register: apiBaseUrl ? `${apiBaseUrl}/api/auth/register` : "",
    login: apiBaseUrl ? `${apiBaseUrl}/api/auth/login` : "",
    refresh: apiBaseUrl ? `${apiBaseUrl}/api/auth/refresh` : "",
    logout: apiBaseUrl ? `${apiBaseUrl}/api/auth/logout` : "",
    logoutAll: apiBaseUrl ? `${apiBaseUrl}/api/auth/logout-all` : "",
    me: apiBaseUrl ? `${apiBaseUrl}/api/auth/me` : "",
  },
};

export const MAX_UPLOAD_SIZE_MB = 15;
export const isApiConfigured = Boolean(apiBaseUrl || (rawUploadApi && rawChatApi));

let authExpiredHandler = null;
let refreshPromise = null;

export const setAuthExpiredHandler = (handler) => {
  authExpiredHandler = handler;
};

const withCsrfHeader = (method, headers) => {
  const nextHeaders = new Headers(headers || {});
  const upperMethod = (method || "GET").toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD" && upperMethod !== "OPTIONS") {
    nextHeaders.set("X-Requested-With", "fetch");
  }
  return nextHeaders;
};

export const refreshSession = async () => {
  if (!API_ENDPOINTS.auth.refresh) {
    return null;
  }

  // Single-flight refresh prevents concurrent 401s from racing on rotating refresh tokens
  if (!refreshPromise) {
    refreshPromise = fetch(API_ENDPOINTS.auth.refresh, {
      method: "POST",
      credentials: "include",
      headers: withCsrfHeader("POST"),
    })
      .then(async (response) => {
        if (!response.ok) {
          return null;
        }
        const data = await response.json().catch(() => null);
        return data?.user || null;
      })
      .catch(() => null)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
};

export const apiFetch = async (url, options = {}) => {
  const { skipAuthRefresh = false, method = "GET", headers, ...rest } = options;
  const requestOptions = {
    ...rest,
    method,
    credentials: "include",
    headers: withCsrfHeader(method, headers),
  };

  let response = await fetch(url, requestOptions);

  if (response.status === 401 && !skipAuthRefresh) {
    const refreshedUser = await refreshSession();
    if (refreshedUser) {
      response = await fetch(url, requestOptions);
    } else if (authExpiredHandler) {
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
