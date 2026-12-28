import { useEffect, useMemo, useRef, useState } from "react";
import {
  API_ENDPOINTS,
  MAX_PDFS_PER_CHAT,
  MAX_UPLOAD_SIZE_MB,
  apiFetch,
  parseApiError,
} from "../config/api.js";
import { uploadFilesConcurrently } from "../utils/parallelUpload.js";

const formatBytes = (bytes) => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const hasPdfMagicBytes = async (file) => {
  if (!file || file.size < 5 || typeof file.slice !== "function") {
    return true;
  }
  try {
    const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    return (
      header[0] === 0x25 &&
      header[1] === 0x50 &&
      header[2] === 0x44 &&
      header[3] === 0x46 &&
      header[4] === 0x2d
    );
  } catch {
    return true;
  }
};

const buildMergedChat = (baseChat, docs) => {
  if (!baseChat) return null;
  return {
    ...baseChat,
    pdf_ids: docs.map((d) => d.pdf_id),
    pdf_count: docs.length,
    pdf_names: docs.map((d) => d.filename || "Untitled.pdf"),
    page_count: docs.reduce((sum, d) => sum + Number(d.page_count || 0), 0),
    size_bytes: docs.reduce((sum, d) => sum + Number(d.size_bytes || 0), 0),
  };
};

const ChatPdfsDrawer = ({
  chatId,
  attachedDocuments = [],
  onUpdated,
  onViewPdf,
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [pendingAttachDocs, setPendingAttachDocs] = useState([]);
  const [deletingPdfIds, setDeletingPdfIds] = useState([]);
  const [uploadResults, setUploadResults] = useState([]);
  const [error, setError] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [availableDocs, setAvailableDocs] = useState([]);
  const [isLoadingAvailable, setIsLoadingAvailable] = useState(false);
  const [availableError, setAvailableError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  const containerRef = useRef(null);
  const fileInputRef = useRef(null);
  const latestDocsRef = useRef(attachedDocuments);
  const pendingAttachIdsRef = useRef(new Set());
  const deletingIdsRef = useRef(new Set());

  useEffect(() => {
    latestDocsRef.current = attachedDocuments;
  }, [attachedDocuments]);

  const displayedAttachedDocs = useMemo(() => {
    const existingIds = new Set(attachedDocuments.map((doc) => doc.pdf_id));
    const extras = pendingAttachDocs.filter((doc) => !existingIds.has(doc.pdf_id));
    return [...attachedDocuments, ...extras];
  }, [attachedDocuments, pendingAttachDocs]);

  const pendingAttachIdSet = useMemo(
    () => new Set(pendingAttachDocs.map((doc) => doc.pdf_id)),
    [pendingAttachDocs],
  );
  const deletingIdSet = useMemo(() => new Set(deletingPdfIds), [deletingPdfIds]);
  const remainingSlots = Math.max(0, MAX_PDFS_PER_CHAT - displayedAttachedDocs.length);
  const attachedIdSet = useMemo(
    () => new Set(displayedAttachedDocs.map((doc) => doc.pdf_id)),
    [displayedAttachedDocs],
  );

  const filteredAvailableDocs = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    return availableDocs.filter((doc) => {
      if (attachedIdSet.has(doc.pdf_id)) return false;
      if (!term) return true;
      return (doc.filename || "").toLowerCase().includes(term);
    });
  }, [availableDocs, attachedIdSet, searchQuery]);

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
    if (!isOpen || !chatId || !API_ENDPOINTS.chatAvailablePdfs(chatId)) {
      return undefined;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsLoadingAvailable(true);
      setAvailableError("");
      try {
        const response = await apiFetch(
          API_ENDPOINTS.chatAvailablePdfs(chatId, searchQuery),
          { signal: controller.signal },
        );
        const data = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setAvailableError(parseApiError(data, "Could not load your uploaded PDFs."));
          return;
        }
        setAvailableDocs(Array.isArray(data?.documents) ? data.documents : []);
      } catch (err) {
        if (err.name === "AbortError") return;
        setAvailableError("Could not reach the server to search PDFs.");
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingAvailable(false);
        }
      }
    }, searchQuery ? 200 : 0);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, chatId, searchQuery, refreshTick]);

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
      if (!(await hasPdfMagicBytes(file))) {
        clientErrors.push({
          filename: file.name,
          status: "error",
          error: "Invalid PDF header.",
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
      const filesToUpload = validFiles.slice(0, remainingSlots);
      const finalStatuses = await uploadFilesConcurrently({
        chatId,
        files: filesToUpload,
        concurrency: 2,
        onProgress: (statuses) => {
          setUploadResults([...clientErrors, ...statuses]);
        },
        onFileComplete: (updatedChat, updatedDocs) => {
          if (onUpdated) {
            const mergedMap = new Map(latestDocsRef.current.map((d) => [d.pdf_id, d]));
            for (const srvDoc of updatedDocs || []) {
              if (!deletingIdsRef.current.has(srvDoc.pdf_id)) {
                mergedMap.set(srvDoc.pdf_id, srvDoc);
              }
            }
            const nextDocs = Array.from(mergedMap.values());
            latestDocsRef.current = nextDocs;
            onUpdated(buildMergedChat(updatedChat, nextDocs), nextDocs);
          }
        },
      });
      setUploadResults([...clientErrors, ...finalStatuses]);
      const anyOk = finalStatuses.some(
        (item) => item.status === "uploaded" || item.status === "duplicate",
      );
      if (anyOk) {
        setRefreshTick((tick) => tick + 1);
      } else if (finalStatuses.length > 0) {
        setError(finalStatuses[0].error || "No PDFs could be uploaded.");
      }
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleAttachExistingPdf = async (doc) => {
    if (!chatId || pendingAttachIdsRef.current.has(doc.pdf_id)) return;
    if (latestDocsRef.current.length + pendingAttachIdsRef.current.size >= MAX_PDFS_PER_CHAT) {
      setError(`This chat already has the maximum of ${MAX_PDFS_PER_CHAT} PDFs.`);
      return;
    }

    setError("");
    pendingAttachIdsRef.current.add(doc.pdf_id);
    setPendingAttachDocs((prev) =>
      prev.some((item) => item.pdf_id === doc.pdf_id) ? prev : [...prev, doc],
    );

    try {
      const response = await apiFetch(API_ENDPOINTS.chatPdfsAttach(chatId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pdf_ids: [doc.pdf_id] }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError(parseApiError(data, `Could not add ${doc.filename} to this chat.`));
        return;
      }
      setAvailableDocs((prev) => prev.filter((item) => item.pdf_id !== doc.pdf_id));
      if (onUpdated && data?.chat && Array.isArray(data?.documents)) {
        // Merge safely so parallel out-of-order responses never drop concurrently added PDFs
        const mergedMap = new Map(latestDocsRef.current.map((d) => [d.pdf_id, d]));
        for (const srvDoc of data.documents) {
          if (!deletingIdsRef.current.has(srvDoc.pdf_id)) {
            mergedMap.set(srvDoc.pdf_id, srvDoc);
          }
        }
        const nextDocs = Array.from(mergedMap.values());
        latestDocsRef.current = nextDocs;
        onUpdated(buildMergedChat(data.chat, nextDocs), nextDocs);
      }
    } catch {
      setError(`Could not reach the server while adding ${doc.filename}.`);
    } finally {
      pendingAttachIdsRef.current.delete(doc.pdf_id);
      setPendingAttachDocs((prev) => prev.filter((item) => item.pdf_id !== doc.pdf_id));
    }
  };

  const handleDeletePdf = async (pdfId) => {
    if (!chatId || deletingIdsRef.current.has(pdfId) || pendingAttachIdsRef.current.has(pdfId)) {
      return;
    }
    setError("");
    deletingIdsRef.current.add(pdfId);
    setDeletingPdfIds((prev) => (prev.includes(pdfId) ? prev : [...prev, pdfId]));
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
        const serverMap = new Map(data.documents.map((d) => [d.pdf_id, d]));
        const nextDocs = latestDocsRef.current
          .filter((d) => d.pdf_id !== pdfId && !deletingIdsRef.current.has(d.pdf_id))
          .map((d) => serverMap.get(d.pdf_id) || d);
        for (const srvDoc of data.documents) {
          if (
            srvDoc.pdf_id !== pdfId &&
            !deletingIdsRef.current.has(srvDoc.pdf_id) &&
            !nextDocs.some((d) => d.pdf_id === srvDoc.pdf_id)
          ) {
            nextDocs.push(srvDoc);
          }
        }
        latestDocsRef.current = nextDocs;
        onUpdated(buildMergedChat(data.chat, nextDocs), nextDocs);
      }
      setRefreshTick((tick) => tick + 1);
    } catch {
      setError("Could not reach the server.");
    } finally {
      deletingIdsRef.current.delete(pdfId);
      setDeletingPdfIds((prev) => prev.filter((id) => id !== pdfId));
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
        <span>PDFs ({displayedAttachedDocs.length})</span>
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
        <div className="pdfs-drawer-panel" role="dialog" aria-label="PDFs in this chat">
          <div className="pdfs-drawer-header">
            <div>
              <strong>Chat PDFs ({displayedAttachedDocs.length}/{MAX_PDFS_PER_CHAT})</strong>
              <span>Private to your account · linked per chat</span>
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
              {isUploading ? "Uploading..." : "+ Upload PDFs"}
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
                  className={`upload-result-row ${
                    item.status === "duplicate"
                      ? "attached"
                      : item.status === "uploading" || item.status === "queued"
                        ? "pending"
                        : item.status
                  }`}
                >
                  <strong title={item.filename}>{item.filename}</strong>
                  <span>
                    {item.status === "uploaded"
                      ? "Indexed"
                      : item.status === "duplicate"
                        ? "Reused (no re-embed)"
                        : item.status === "uploading"
                          ? "Indexing..."
                          : item.status === "queued"
                            ? "Queued"
                            : item.error || "Failed"}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="pdfs-drawer-section">
            <h4 className="pdfs-section-label">In this chat</h4>
            {displayedAttachedDocs.length === 0 ? (
              <p className="pdfs-empty-note">
                No PDFs in this chat yet. Click <strong>+ Upload PDFs</strong> or add one from your
                other chats below.
              </p>
            ) : (
              <div className="pdfs-list">
                {displayedAttachedDocs.map((doc) => {
                  const meta = [];
                  if (doc.page_count) {
                    meta.push(`${doc.page_count} ${doc.page_count === 1 ? "page" : "pages"}`);
                  }
                  const size = formatBytes(doc.size_bytes);
                  if (size) meta.push(size);
                  const sharedCount = Number(doc.shared_chat_count || 1);
                  const isShared = sharedCount > 1;
                  const isLinking = pendingAttachIdSet.has(doc.pdf_id);
                  const isDeleting = deletingIdSet.has(doc.pdf_id);

                  return (
                    <div
                      className={`pdf-row ${isLinking ? "pending-attach" : "attached clickable"}`}
                      key={doc.pdf_id}
                      role={isLinking ? undefined : "button"}
                      tabIndex={isLinking ? undefined : 0}
                      title={isLinking ? `Linking ${doc.filename}...` : `Click to view ${doc.filename}`}
                      onClick={() => {
                        if (!isLinking && onViewPdf) {
                          setIsOpen(false);
                          onViewPdf(doc);
                        }
                      }}
                      onKeyDown={(event) => {
                        if (!isLinking && onViewPdf && (event.key === "Enter" || event.key === " ")) {
                          event.preventDefault();
                          setIsOpen(false);
                          onViewPdf(doc);
                        }
                      }}
                    >
                      <span className="pdf-row-icon" aria-hidden="true">PDF</span>
                      <div className="pdf-row-copy">
                        <strong title={doc.filename}>{doc.filename}</strong>
                        <span>
                          {meta.join(" · ")}
                          {isLinking ? (
                            <em className="pdf-shared-pill linking">Linking...</em>
                          ) : (
                            isShared && (
                              <em className="pdf-shared-pill">{sharedCount} chats</em>
                            )
                          )}
                        </span>
                      </div>
                      {!isLinking && (
                        <>
                          <button
                            type="button"
                            className="pdf-row-action view"
                            onClick={(event) => {
                              event.stopPropagation();
                              if (onViewPdf) {
                                setIsOpen(false);
                                onViewPdf(doc);
                              }
                            }}
                            title="View PDF"
                          >
                            View
                          </button>
                          <button
                            type="button"
                            className="pdf-row-action remove"
                            disabled={isDeleting}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleDeletePdf(doc.pdf_id);
                            }}
                            title={
                              isShared
                                ? "Remove from this chat (kept in other chats using it)"
                                : "Permanently delete this PDF"
                            }
                          >
                            {isDeleting ? "..." : isShared ? "Remove" : "Delete"}
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="pdfs-drawer-section library">
            <h4 className="pdfs-section-label">Add from other chats (no re-embed)</h4>
            <div className="pdfs-search-wrap">
              <svg
                className="pdfs-search-icon"
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                type="search"
                className="pdfs-search-input"
                placeholder="Search your uploaded PDFs..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                aria-label="Search uploaded PDFs from other chats"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="pdfs-search-clear"
                  aria-label="Clear PDF search"
                  onClick={() => setSearchQuery("")}
                >
                  ×
                </button>
              )}
            </div>

            {availableError ? (
              <p className="pdfs-drawer-error" role="alert">
                {availableError}
              </p>
            ) : isLoadingAvailable && filteredAvailableDocs.length === 0 ? (
              <p className="pdfs-empty-note">Searching your PDFs...</p>
            ) : filteredAvailableDocs.length === 0 ? (
              <p className="pdfs-empty-note">
                {searchQuery.trim()
                  ? "No matching PDFs found in your other chats."
                  : "No other uploaded PDFs available to link."}
              </p>
            ) : (
              <div className="pdfs-list pdfs-available-list">
                {filteredAvailableDocs.map((doc) => {
                  const meta = [];
                  if (doc.page_count) {
                    meta.push(`${doc.page_count} ${doc.page_count === 1 ? "page" : "pages"}`);
                  }
                  const size = formatBytes(doc.size_bytes);
                  if (size) meta.push(size);
                  const sharedCount = Number(doc.shared_chat_count || 1);
                  const isLinking = pendingAttachIdSet.has(doc.pdf_id);

                  return (
                    <div className="pdf-row" key={doc.pdf_id}>
                      <span className="pdf-row-icon muted" aria-hidden="true">PDF</span>
                      <div className="pdf-row-copy">
                        <strong title={doc.filename}>{doc.filename}</strong>
                        <span>
                          {meta.join(" · ")}
                          {sharedCount > 1 && (
                            <em className="pdf-shared-pill">{sharedCount} chats</em>
                          )}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="pdf-row-action add"
                        disabled={isLinking || remainingSlots <= 0}
                        onClick={() => handleAttachExistingPdf(doc)}
                        title="Add to this chat instantly without re-embedding"
                      >
                        {isLinking ? "..." : "+ Add"}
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
