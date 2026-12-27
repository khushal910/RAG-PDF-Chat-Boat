import { useEffect, useRef, useState } from "react";
import {
  API_ENDPOINTS,
  MAX_PDFS_PER_CHAT,
  MAX_UPLOAD_SIZE_MB,
  apiFetch,
  parseApiError,
} from "../config/api.js";

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const ChatPdfsDrawer = ({
  chatId,
  attachedDocuments = [],
  onUpdated,
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [libraryDocs, setLibraryDocs] = useState([]);
  const [isLoadingLibrary, setIsLoadingLibrary] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [busyPdfId, setBusyPdfId] = useState("");
  const [uploadResults, setUploadResults] = useState([]);
  const [error, setError] = useState("");

  const containerRef = useRef(null);
  const fileInputRef = useRef(null);

  const attachedIds = new Set(attachedDocuments.map((doc) => doc.pdf_id));
  const availableFromLibrary = libraryDocs.filter((doc) => !attachedIds.has(doc.pdf_id));
  const remainingSlots = Math.max(0, MAX_PDFS_PER_CHAT - attachedDocuments.length);

  useEffect(() => {
    if (!isOpen) return undefined;

    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !API_ENDPOINTS.pdfs) return undefined;

    let cancelled = false;
    const loadLibrary = async () => {
      setIsLoadingLibrary(true);
      try {
        const response = await apiFetch(`${API_ENDPOINTS.pdfs}?limit=100`);
        const data = await response.json().catch(() => null);
        if (!cancelled && response.ok) {
          setLibraryDocs(Array.isArray(data?.documents) ? data.documents : []);
        }
      } catch {
        // Non-blocking: attached PDFs still display
      } finally {
        if (!cancelled) setIsLoadingLibrary(false);
      }
    };

    loadLibrary();
    return () => {
      cancelled = true;
    };
  }, [isOpen, attachedDocuments.length]);

  const handleFilesSelected = async (event) => {
    const selected = Array.from(event.target.files || []);
    event.target.value = "";
    if (!selected.length || !chatId || isUploading) return;

    setError("");
    setUploadResults([]);

    if (remainingSlots <= 0) {
      setError(`This chat already has the maximum of ${MAX_PDFS_PER_CHAT} PDFs.`);
      return;
    }

    const validFiles = [];
    const clientErrors = [];

    for (const file of selected) {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      if (!isPdf) {
        clientErrors.push({ filename: file.name, status: "error", error: "Not a PDF file." });
        continue;
      }
      if (file.size === 0) {
        clientErrors.push({ filename: file.name, status: "error", error: "File is empty." });
        continue;
      }
      if (file.size > MAX_UPLOAD_SIZE_MB * 1024 * 1024) {
        clientErrors.push({
          filename: file.name,
          status: "error",
          error: `Exceeds ${MAX_UPLOAD_SIZE_MB} MB limit.`,
        });
        continue;
      }
      validFiles.push(file);
    }

    if (!validFiles.length) {
      setUploadResults(clientErrors);
      setError("No valid PDF files selected.");
      return;
    }

    setIsUploading(true);
    try {
      const formData = new FormData();
      for (const file of validFiles.slice(0, remainingSlots)) {
        formData.append("files", file);
      }

      const response = await apiFetch(API_ENDPOINTS.chatPdfs(chatId), {
        method: "POST",
        body: formData,
      });
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        setError(parseApiError(data, "Could not upload PDFs to this chat."));
        if (clientErrors.length) setUploadResults(clientErrors);
        return;
      }

      const combinedResults = [...clientErrors, ...(Array.isArray(data?.results) ? data.results : [])];
      setUploadResults(combinedResults);
      if (onUpdated && data?.chat && Array.isArray(data?.documents)) {
        onUpdated(data.chat, data.documents);
      }
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleAttachFromLibrary = async (pdfId) => {
    if (!chatId || busyPdfId) return;
    setError("");
    setBusyPdfId(pdfId);
    try {
      const response = await apiFetch(API_ENDPOINTS.chatPdfsAttach(chatId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pdf_ids: [pdfId] }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError(parseApiError(data, "Could not attach PDF."));
        return;
      }
      if (onUpdated && data?.chat && Array.isArray(data?.documents)) {
        onUpdated(data.chat, data.documents);
      }
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusyPdfId("");
    }
  };

  const handleDetachPdf = async (pdfId) => {
    if (!chatId || busyPdfId) return;
    setError("");
    setBusyPdfId(pdfId);
    try {
      const response = await apiFetch(API_ENDPOINTS.chatPdfItem(chatId, pdfId), {
        method: "DELETE",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError(parseApiError(data, "Could not remove PDF from chat."));
        return;
      }
      if (onUpdated && data?.chat && Array.isArray(data?.documents)) {
        onUpdated(data.chat, data.documents);
      }
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusyPdfId("");
    }
  };

  return (
    <div className="pdfs-drawer-wrap" ref={containerRef}>
      <button
        type="button"
        className={`pdfs-trigger-button ${isOpen ? "open" : ""}`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
        <span>PDFs ({attachedDocuments.length})</span>
        <svg
          className="pdfs-trigger-chevron"
          viewBox="0 0 24 24"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {isOpen && (
        <div className="pdfs-drawer-panel" role="dialog" aria-label="Manage PDFs in this chat">
          <div className="pdfs-drawer-header">
            <div>
              <strong>Chat PDFs ({attachedDocuments.length}/{MAX_PDFS_PER_CHAT})</strong>
              <span>Answers search across all attached PDFs</span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              className="sr-only-input"
              onChange={handleFilesSelected}
              disabled={isUploading || remainingSlots <= 0}
            />
            <button
              type="button"
              className="button small-button"
              disabled={isUploading || remainingSlots <= 0}
              onClick={() => fileInputRef.current?.click()}
            >
              {isUploading && <span className="button-spinner" aria-hidden="true" />}
              {isUploading ? "Uploading..." : "+ Add PDFs"}
            </button>
          </div>

          {error && (
            <p className="pdfs-drawer-error" role="alert">
              {error}
            </p>
          )}

          {uploadResults.length > 0 && (
            <div className="upload-results-list" aria-live="polite">
              {uploadResults.map((item, idx) => (
                <div
                  key={`${item.filename}-${idx}`}
                  className={`upload-result-row ${item.status}`}
                >
                  <strong title={item.filename}>{item.filename}</strong>
                  <span>
                    {item.status === "uploaded"
                      ? "Indexed"
                      : item.status === "attached"
                        ? "Reused"
                        : item.error || "Failed"}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="pdfs-drawer-section">
            <h4 className="pdfs-section-label">Attached to this chat</h4>
            {attachedDocuments.length === 0 ? (
              <p className="pdfs-empty-note">
                No PDFs attached. Upload a PDF or add one from your library below.
              </p>
            ) : (
              <div className="pdfs-list">
                {attachedDocuments.map((doc) => {
                  const meta = [];
                  if (doc.page_count) {
                    meta.push(`${doc.page_count} ${doc.page_count === 1 ? "page" : "pages"}`);
                  }
                  const size = formatBytes(doc.size_bytes);
                  if (size) meta.push(size);
                  const isBusy = busyPdfId === doc.pdf_id;

                  return (
                    <div className="pdf-row attached" key={doc.pdf_id}>
                      <span className="pdf-row-icon" aria-hidden="true">PDF</span>
                      <div className="pdf-row-copy">
                        <strong title={doc.filename}>{doc.filename}</strong>
                        {meta.length > 0 && <span>{meta.join(" · ")}</span>}
                      </div>
                      <button
                        type="button"
                        className="pdf-row-action remove"
                        disabled={Boolean(busyPdfId) || isUploading}
                        onClick={() => handleDetachPdf(doc.pdf_id)}
                        title="Remove from this chat (stays in your library)"
                      >
                        {isBusy ? "..." : "Remove"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="pdfs-drawer-section library">
            <h4 className="pdfs-section-label">
              Add from your library{" "}
              {!isLoadingLibrary && availableFromLibrary.length > 0
                ? `(${availableFromLibrary.length})`
                : ""}
            </h4>
            {isLoadingLibrary && libraryDocs.length === 0 ? (
              <p className="pdfs-empty-note">Loading library...</p>
            ) : availableFromLibrary.length === 0 ? (
              <p className="pdfs-empty-note">
                {libraryDocs.length === 0
                  ? "No other PDFs uploaded yet."
                  : "All your library PDFs are already attached to this chat."}
              </p>
            ) : (
              <div className="pdfs-list">
                {availableFromLibrary.map((doc) => {
                  const isBusy = busyPdfId === doc.pdf_id;
                  return (
                    <div className="pdf-row" key={doc.pdf_id}>
                      <span className="pdf-row-icon muted" aria-hidden="true">PDF</span>
                      <div className="pdf-row-copy">
                        <strong title={doc.filename}>{doc.filename}</strong>
                        <span>
                          {doc.page_count ? `${doc.page_count}p` : ""}
                          {doc.page_count && doc.size_bytes ? " · " : ""}
                          {formatBytes(doc.size_bytes)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="pdf-row-action add"
                        disabled={Boolean(busyPdfId) || isUploading || remainingSlots <= 0}
                        onClick={() => handleAttachFromLibrary(doc.pdf_id)}
                      >
                        {isBusy ? "..." : "+ Add"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ChatPdfsDrawer;
