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
};

export const isApiConfigured = Boolean(apiBaseUrl || (rawUploadApi && rawChatApi));
