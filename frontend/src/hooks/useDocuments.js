import { useCallback, useEffect, useState } from "react";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";

const useDocuments = () => {
  const [documents, setDocuments] = useState([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(() => Boolean(API_ENDPOINTS.pdfs));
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
      const url = API_ENDPOINTS.pdfs ? `${API_ENDPOINTS.pdfs}?limit=100` : "";
      const response = await apiFetch(url);
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(parseApiError(data, "Could not load document history."));
      }

      const list = Array.isArray(data?.documents) ? data.documents : [];
      setDocuments(list);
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
      return;
    }

    let cancelled = false;

    const initialLoad = async () => {
      try {
        const response = await apiFetch(`${API_ENDPOINTS.pdfs}?limit=100`);
        const data = await response.json().catch(() => null);

        if (cancelled) return;

        if (!response.ok) {
          throw new Error(parseApiError(data, "Could not load document history."));
        }

        setDocuments(Array.isArray(data?.documents) ? data.documents : []);
        setHistoryError("");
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

      setDocuments((prev) =>
        prev.map((doc) =>
          doc.pdf_id === pdfId ? { ...doc, filename: data.document.filename } : doc,
        ),
      );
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

      let remaining = [];
      setDocuments((prev) => {
        remaining = prev.filter((doc) => doc.pdf_id !== pdfId);
        return remaining;
      });
      return { ok: true, remaining };
    } catch (requestError) {
      return { ok: false, error: requestError.message || "Could not delete PDF." };
    } finally {
      setDeletingId("");
    }
  }, []);

  const clearDocumentPreview = useCallback((pdfId) => {
    setDocuments((prev) =>
      prev.map((doc) =>
        doc.pdf_id === pdfId
          ? {
              ...doc,
              message_count: 0,
              last_message: "",
              last_message_role: "",
              last_message_at: null,
            }
          : doc,
      ),
    );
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
    clearDocumentPreview,
  };
};

export default useDocuments;
