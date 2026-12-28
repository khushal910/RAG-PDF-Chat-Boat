import { useEffect, useState } from "react";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import { sanitizeDownloadFilename } from "../utils/urlSanitize.js";

const PdfViewerModal = ({ chatId, pdf, onClose }) => {
  const [viewerState, setViewerState] = useState({
    key: "",
    blobUrl: "",
    error: "",
  });

  const pdfId = pdf?.pdf_id || "";
  const filename = pdf?.filename || "document.pdf";
  const parsedPage = Number(pdf?.page);
  const flooredPage = Number.isFinite(parsedPage) ? Math.floor(parsedPage) : 0;
  const targetPage = Number.isInteger(flooredPage) && flooredPage > 0 ? flooredPage : 0;
  const requestKey = chatId && pdfId ? `${chatId}:${pdfId}` : "";

  const isLoading = Boolean(requestKey) && viewerState.key !== requestKey;
  const blobUrl = viewerState.key === requestKey ? viewerState.blobUrl : "";
  const error = viewerState.key === requestKey ? viewerState.error : "";

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!requestKey || !API_ENDPOINTS.chatPdfFile(chatId, pdfId)) {
      return undefined;
    }

    let cancelled = false;
    let createdObjectUrl = "";

    const loadPdf = async () => {
      try {
        const response = await apiFetch(API_ENDPOINTS.chatPdfFile(chatId, pdfId));
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          const message = parseApiError(
            data,
            response.status === 404
              ? "Original PDF file is not stored for this document. Re-upload it in this chat to view it."
              : "Could not load the PDF file.",
          );
          if (!cancelled) {
            setViewerState({ key: requestKey, blobUrl: "", error: message });
          }
          return;
        }

        const rawBlob = await response.blob();
        const pdfBlob =
          rawBlob.type === "application/pdf"
            ? rawBlob
            : new Blob([rawBlob], { type: "application/pdf" });
        createdObjectUrl = URL.createObjectURL(pdfBlob);

        if (!cancelled) {
          setViewerState({ key: requestKey, blobUrl: createdObjectUrl, error: "" });
        } else {
          URL.revokeObjectURL(createdObjectUrl);
        }
      } catch {
        if (!cancelled) {
          setViewerState({
            key: requestKey,
            blobUrl: "",
            error: "Could not reach the server to load this PDF.",
          });
        }
      }
    };

    loadPdf();

    return () => {
      cancelled = true;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [requestKey, chatId, pdfId]);

  const iframeSrc = blobUrl
    ? `${blobUrl}${targetPage > 0 ? `#page=${targetPage}` : ""}`
    : "";

  const handleOpenNewTab = () => {
    if (!iframeSrc) return;
    window.open(iframeSrc, "_blank", "noopener,noreferrer");
  };

  const handleDownload = () => {
    if (!blobUrl) return;
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = sanitizeDownloadFilename(filename);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  return (
    <div
      className="pdf-viewer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Viewing ${filename}`}
      onClick={onClose}
    >
      <div className="pdf-viewer-shell" onClick={(event) => event.stopPropagation()}>
        <header className="pdf-viewer-header">
          <div className="pdf-viewer-title">
            <span className="pdf-row-icon" aria-hidden="true">PDF</span>
            <div className="pdf-viewer-title-copy">
              <strong title={filename}>{filename}</strong>
              {targetPage > 0 && <span>Opened at page {targetPage}</span>}
            </div>
          </div>

          <div className="pdf-viewer-actions">
            {blobUrl && (
              <>
                <button
                  type="button"
                  className="button ghost-button small-button"
                  onClick={handleOpenNewTab}
                >
                  Open in tab
                </button>
                <button
                  type="button"
                  className="button secondary small-button"
                  onClick={handleDownload}
                >
                  Download
                </button>
              </>
            )}
            <button
              type="button"
              className="icon-button pdf-viewer-close"
              onClick={onClose}
              aria-label="Close PDF viewer"
              title="Close (Esc)"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </header>

        <div className="pdf-viewer-body">
          {isLoading && (
            <div className="pdf-viewer-state" role="status">
              <span className="spinner" aria-hidden="true" />
              <strong>Loading PDF...</strong>
            </div>
          )}

          {!isLoading && error && (
            <div className="pdf-viewer-state error" role="alert">
              <strong>Preview unavailable</strong>
              <p>{error}</p>
            </div>
          )}

          {!isLoading && !error && iframeSrc && (
            <iframe
              key={iframeSrc}
              src={iframeSrc}
              title={filename}
              className="pdf-viewer-iframe"
              referrerPolicy="no-referrer"
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default PdfViewerModal;
