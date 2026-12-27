import { useCallback, useEffect, useState } from "react";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import {
  getCachedDocuments,
  isDocumentsCacheFresh,
  preloadConversation,
  removeCachedConversation,
  setCachedDocuments,
  updateCachedConversationDocument,
} from "../utils/chatCache.js";

const PRELOAD_TOP_COUNT = 3;

const scheduleIdlePreload = (docs) => {
  if (!Array.isArray(docs) || docs.length === 0) return () => {};
  const targets = docs.slice(0, PRELOAD_TOP_COUNT).map((doc) => doc.pdf_id);

  const runPreload = () => {
    targets.forEach((pdfId, index) => {
      // Stagger slightly so idle preloads don't spike concurrent requests on Render free tier
      window.setTimeout(() => preloadConversation(pdfId), index * 180);
    });
  };

  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(runPreload, { timeout: 1200 });
    return () => window.cancelIdleCallback(id);
  }
  const timerId = window.setTimeout(runPreload, 350);
  return () => window.clearTimeout(timerId);
};

const useDocuments = () => {
  const [documents, setDocuments] = useState(() => getCachedDocuments() || []);
  const [isLoadingHistory, setIsLoadingHistory] = useState(
    () => Boolean(API_ENDPOINTS.pdfs) && !getCachedDocuments(),
  );
  const [historyError, setHistoryError] = useState("");
  const [renamingId, setRenamingId] = useState("");
  const [deletingId, setDeletingId] = useState("");

  const fetchDocuments = useCallback(async ({ showLoading = false } = {}) => {
    if (!API_ENDPOINTS.pdfs) {
      return [];
    }

    if (showLoading) {
      setIsLoadingHistory(true);
    }
    setHistoryError("");

    try {
      const response = await apiFetch(`${API_ENDPOINTS.pdfs}?limit=100`);
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(parseApiError(data, "Could not load document history."));
      }

      const list = Array.isArray(data?.documents) ? data.documents : [];
      setDocuments(list);
      setCachedDocuments(list);
      return list;
    } catch (requestError) {
      console.error("Failed to load PDF history:", requestError);
      setHistoryError(requestError.message || "Could not load document history.");
      return [];
    } finally {
      if (showLoading) {
        setIsLoadingHistory(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!API_ENDPOINTS.pdfs) {
      return undefined;
    }

    const cached = getCachedDocuments();
    if (cached && isDocumentsCacheFresh()) {
      return scheduleIdlePreload(cached);
    }

    let cancelled = false;
    let cancelPreload = () => {};

    const initialLoad = async () => {
      try {
        const response = await apiFetch(`${API_ENDPOINTS.pdfs}?limit=100`);
        const data = await response.json().catch(() => null);

        if (cancelled) return;

        if (!response.ok) {
          throw new Error(parseApiError(data, "Could not load document history."));
        }

        const list = Array.isArray(data?.documents) ? data.documents : [];
        setDocuments(list);
        setCachedDocuments(list);
        setHistoryError("");
        cancelPreload = scheduleIdlePreload(list);
      } catch (requestError) {
        console.error("Failed to load PDF history:", requestError);
        if (!cancelled) {
          setHistoryError(requestError.message || "Could not load document history.");
        }
      } finally {
        if (!cancelled) {
          setIsLoadingHistory(false);
        }
      }
    };

    initialLoad();

    return () => {
      cancelled = true;
      cancelPreload();
    };
  }, []);

  const renameDocument = useCallback(async (pdfId, newFilename) => {
    if (!API_ENDPOINTS.pdfDetail(pdfId)) {
      return { ok: false, error: "API URL is not configured." };
    }

    setRenamingId(pdfId);
    try {
      const response = await apiFetch(API_ENDPOINTS.pdfDetail(pdfId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: newFilename }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.document) {
        return { ok: false, error: parseApiError(data, "Could not rename PDF.") };
      }

      const nextName = data.document.filename;
      updateCachedConversationDocument(pdfId, { filename: nextName });
      setDocuments((prev) => {
        const next = prev.map((doc) =>
          doc.pdf_id === pdfId ? { ...doc, filename: nextName } : doc,
        );
        setCachedDocuments(next);
        return next;
      });
      return { ok: true, document: data.document };
    } catch (requestError) {
      return { ok: false, error: requestError.message || "Could not rename PDF." };
    } finally {
      setRenamingId("");
    }
  }, []);

  const deleteDocument = useCallback(async (pdfId) => {
    if (!API_ENDPOINTS.pdfDetail(pdfId)) {
      return { ok: false, error: "API URL is not configured." };
    }

    setDeletingId(pdfId);
    try {
      const response = await apiFetch(API_ENDPOINTS.pdfDetail(pdfId), {
        method: "DELETE",
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        return { ok: false, error: parseApiError(data, "Failed to delete PDF.") };
      }

      removeCachedConversation(pdfId);
      let remaining = [];
      setDocuments((prev) => {
        remaining = prev.filter((doc) => doc.pdf_id !== pdfId);
        setCachedDocuments(remaining);
        return remaining;
      });
      return { ok: true, remaining };
    } catch (requestError) {
      return { ok: false, error: requestError.message || "Could not delete PDF." };
    } finally {
      setDeletingId("");
    }
  }, []);

  return {
    documents,
    setDocuments,
    isLoadingHistory,
    historyError,
    renamingId,
    deletingId,
    fetchDocuments,
    renameDocument,
    deleteDocument,
  };
};

export default useDocuments;
