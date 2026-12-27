import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { API_ENDPOINTS } from "../config/api.js";

const GetPdf = () => {
  const [pdfFile, setPdfFile] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();

  const handleFileChange = (e) => {
    if (isUploading) {
      return;
    }

    const file = e.target.files[0];
    setError("");

    if (!file) {
      setPdfFile(null);
      return;
    }

    const isPdf =
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

    if (isPdf) {
      setPdfFile(file);
    } else {
      setError("Please select a valid PDF file.");
      setPdfFile(null);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (isUploading) {
      return;
    }

    if (!pdfFile) {
      setError("Please select a PDF file first.");
      return;
    }

    const uploadApi = API_ENDPOINTS.upload;

    if (!uploadApi) {
      setError("API URL is not configured. Set VITE_API_BASE_URL in your environment.");
      return;
    }

    try {
      setError("");
      setIsUploading(true);

      const formData = new FormData();
      formData.append("file", pdfFile);

      const response = await fetch(uploadApi, {
        method: "POST",
        body: formData,
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.pdf_id) {
        const detail = Array.isArray(data?.detail)
          ? data.detail.map((entry) => entry.msg).join(", ")
          : data?.detail || data?.message || "Upload failed. Please try again.";
        setError(detail);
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

  return (
    <main className="app-shell">
      <section className="upload-page">
        <div className="upload-panel loading-anchor">
          {isUploading && (
            <div className="loading-overlay" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <strong>Uploading PDF</strong>
              <span>Indexing document in MongoDB...</span>
            </div>
          )}

          <p className="eyebrow">Upload Document</p>
          <h2>Choose a PDF to start chatting.</h2>
          <p className="lead">
            Select a document from your device. Once it is ready, you can move
            directly into the chat workspace.
          </p>

          <form className="upload-form" onSubmit={handleSubmit}>
            <label className="dropzone">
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
                <span>Selected:</span>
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
