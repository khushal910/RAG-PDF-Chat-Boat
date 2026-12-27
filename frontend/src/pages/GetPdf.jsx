import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { API_ENDPOINTS, MAX_UPLOAD_SIZE_MB, apiFetch, parseApiError } from "../config/api.js";
import { useAuth } from "../context/AuthContext.jsx";

const GetPdf = () => {
  const [pdfFile, setPdfFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const { user, logout } = useAuth();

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

      navigate(`/chat/${data.pdf_id}`);
    } catch (requestError) {
      console.error(requestError);
      setError("Could not reach the backend server. Please try again.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <main className="app-shell">
      <section className="upload-page">
        <div className="upload-topbar">
          <span className="nav-user-label" title={user?.email}>
            Signed in as <strong>{user?.name || user?.email}</strong>
          </span>
          <button
            type="button"
            className="button ghost-button small-button"
            onClick={handleSignOut}
            disabled={isUploading}
          >
            Sign out
          </button>
        </div>

        <div className="upload-panel loading-anchor">
          {isUploading && (
            <div className="loading-overlay" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <strong>Uploading PDF</strong>
              <span>Extracting text &amp; indexing securely...</span>
            </div>
          )}

          <p className="eyebrow">Upload Document</p>
          <h2>Choose a PDF to start chatting.</h2>
          <p className="lead">
            Max {MAX_UPLOAD_SIZE_MB} MB per file. Your documents stay private to your account.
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
      </section>
    </main>
  );
};

export default GetPdf;
