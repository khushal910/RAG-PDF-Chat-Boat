import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import HistorySidebar from "../components/HistorySidebar.jsx";
import { API_ENDPOINTS, MAX_UPLOAD_SIZE_MB, apiFetch, parseApiError } from "../config/api.js";
import useDocuments from "../hooks/useDocuments.js";
import { setCachedConversation, setCachedDocuments } from "../utils/chatCache.js";

const GetPdf = () => {
  const [pdfFile, setPdfFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  const navigate = useNavigate();
  const {
    documents,
    isLoadingHistory,
    historyError,
    renamingId,
    deletingId,
    fetchDocuments,
    renameDocument,
    deleteDocument,
  } = useDocuments();

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        if (deleteTarget && !deletingId) setDeleteTarget(null);
        if (isMobileSidebarOpen) setIsMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [deleteTarget, deletingId, isMobileSidebarOpen]);

  const validateAndSelectFile = (file) => {
    setError("");
    if (!file) {
      setPdfFile(null);
      return;
    }

    const isPdf =
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

    if (!isPdf) {
      setError("Please select a valid PDF file.");
      setPdfFile(null);
      return;
    }

    if (file.size === 0) {
      setError("The selected PDF file is empty.");
      setPdfFile(null);
      return;
    }

    if (file.size > MAX_UPLOAD_SIZE_MB * 1024 * 1024) {
      setError(`PDF exceeds the ${MAX_UPLOAD_SIZE_MB} MB upload limit.`);
      setPdfFile(null);
      return;
    }

    setPdfFile(file);
  };

  const handleFileChange = (e) => {
    if (isUploading) return;
    validateAndSelectFile(e.target.files?.[0]);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (!isUploading) setIsDragging(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isUploading) return;
    const droppedFile = e.dataTransfer.files?.[0];
    validateAndSelectFile(droppedFile);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (isUploading) return;

    if (!pdfFile) {
      setError("Please select a PDF file first.");
      return;
    }

    if (!API_ENDPOINTS.upload) {
      setError("API URL is not configured. Set VITE_API_BASE_URL in your environment.");
      return;
    }

    try {
      setError("");
      setIsUploading(true);

      const formData = new FormData();
      formData.append("file", pdfFile);

      const response = await apiFetch(API_ENDPOINTS.upload, {
        method: "POST",
        body: formData,
      });

      const data = await response.json().catch(() => null);

      if (response.status === 401) {
        navigate("/login", { replace: true, state: { from: "/get-pdf" } });
        return;
      }

      if (!response.ok || !data?.pdf_id) {
        setError(parseApiError(data, "Upload failed. Please try again."));
        return;
      }

      if (data.document && !data.deduplicated) {
        setCachedConversation(data.pdf_id, data.document, []);
        setCachedDocuments([
          data.document,
          ...documents.filter((doc) => doc.pdf_id !== data.pdf_id),
        ]);
      }

      navigate(`/chat/${data.pdf_id}`);
    } catch (requestError) {
      console.error(requestError);
      setError("Could not reach the backend server. Please try again.");
    } finally {
      setIsUploading(false);
    }
  };

  const confirmDeleteDocument = async () => {
    if (!deleteTarget || deletingId) return;
    const result = await deleteDocument(deleteTarget.pdf_id);
    if (!result.ok) {
      setError(result.error || "Could not delete PDF.");
    }
    setDeleteTarget(null);
  };

  return (
    <main className={`chat-shell ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <HistorySidebar
        documents={documents}
        isLoading={isLoadingHistory}
        error={historyError}
        deletingId={deletingId}
        renamingId={renamingId}
        isOpenMobile={isMobileSidebarOpen}
        isCollapsed={isSidebarCollapsed}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        onRetry={() => fetchDocuments({ showLoading: true })}
        onRequestDelete={(doc) => setDeleteTarget(doc)}
        onRename={renameDocument}
      />

      <section className="chat-workspace upload-workspace">
        <header className="chat-page-header">
          <div className="chat-header-left">
            <button
              type="button"
              className="icon-button mobile-only"
              onClick={() => setIsMobileSidebarOpen(true)}
              aria-label="Open history"
              title="Open history"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>

            {isSidebarCollapsed && (
              <button
                type="button"
                className="icon-button desktop-only"
                onClick={() => setIsSidebarCollapsed(false)}
                aria-label="Expand history sidebar"
                title="Show history"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                  <polyline points="13 9 16 12 13 15" />
                </svg>
              </button>
            )}

            <div className="chat-title-block">
              <p className="eyebrow">Upload Document</p>
              <h2>Add a new PDF to your workspace</h2>
            </div>
          </div>

          {documents.length > 0 && (
            <button
              type="button"
              className="button ghost-button small-button"
              onClick={() => navigate(`/chat/${documents[0].pdf_id}`)}
              disabled={isUploading}
            >
              Recent Chat
            </button>
          )}
        </header>

        <div className="upload-scroll-area">
          <div className="upload-panel loading-anchor">
            {isUploading && (
              <div className="loading-overlay" role="status" aria-live="polite">
                <span className="spinner" aria-hidden="true" />
                <strong>Uploading PDF</strong>
                <span>Extracting text &amp; indexing securely...</span>
              </div>
            )}

            <p className="eyebrow">New Conversation</p>
            <h2>Choose a PDF to start chatting.</h2>
            <p className="lead">
              Max {MAX_UPLOAD_SIZE_MB} MB per file. Your documents and chat history stay private to your account.
            </p>

            <form className="upload-form" onSubmit={handleSubmit}>
              <label
                className={`dropzone ${isDragging ? "dragging" : ""}`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <span>
                  <strong>Drop in your PDF</strong>
                  <br />
                  or browse from your computer
                </span>
                <input
                  className="file-input"
                  name="file"
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={handleFileChange}
                  disabled={isUploading}
                />
              </label>

              {pdfFile && (
                <p className="selected-file" title={pdfFile.name}>
                  <span>
                    Selected ({(pdfFile.size / (1024 * 1024)).toFixed(2)} MB):
                  </span>
                  <strong>{pdfFile.name}</strong>
                </p>
              )}

              {error && (
                <p className="chat-error" role="alert">
                  {error}
                </p>
              )}

              <div className="action-row">
                <button className="button" type="submit" disabled={isUploading}>
                  {isUploading && <span className="button-spinner" aria-hidden="true" />}
                  {isUploading ? "Uploading..." : "Submit and Go to Chat"}
                </button>
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => navigate("/")}
                  disabled={isUploading}
                >
                  Back Home
                </button>
              </div>
            </form>
          </div>
        </div>
      </section>

      {deleteTarget && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          onClick={() => !deletingId && setDeleteTarget(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 id="delete-modal-title">Delete PDF?</h3>
            <p className="lead modal-copy">
              This will permanently remove <strong>{deleteTarget.filename}</strong>, its indexed chunks, and its chat history.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="button secondary small-button"
                onClick={() => setDeleteTarget(null)}
                disabled={Boolean(deletingId)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button danger-button small-button"
                onClick={confirmDeleteDocument}
                disabled={Boolean(deletingId)}
              >
                {deletingId ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};

export default GetPdf;
