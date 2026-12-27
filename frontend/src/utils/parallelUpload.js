import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";

const DEFAULT_CONCURRENCY = 2;

/**
 * Uploads PDFs to a specific chat one file per request with bounded concurrency (default 2).
 * Gives live per-file progress, avoids Render request timeouts, and lets the user chat
 * as soon as the first PDF finishes indexing.
 */
export const uploadFilesConcurrently = async ({
  chatId,
  files,
  concurrency = DEFAULT_CONCURRENCY,
  onProgress,
  onFileComplete,
}) => {
  const endpoint = API_ENDPOINTS.chatPdfs(chatId);
  const queue = files.map((file, index) => ({ file, index }));
  const statuses = files.map((file) => ({
    filename: file.name,
    status: "queued", // "queued" | "uploading" | "uploaded" | "duplicate" | "error"
    error: "",
  }));

  const emitProgress = () => {
    if (onProgress) onProgress(statuses.map((s) => ({ ...s })));
  };
  emitProgress();

  const worker = async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      const { file, index } = next;

      statuses[index] = { filename: file.name, status: "uploading", error: "" };
      emitProgress();

      try {
        const formData = new FormData();
        formData.append("files", file);

        const response = await apiFetch(endpoint, {
          method: "POST",
          body: formData,
        });
        const data = await response.json().catch(() => null);

        if (!response.ok) {
          statuses[index] = {
            filename: file.name,
            status: "error",
            error: parseApiError(data, "Upload failed."),
          };
          emitProgress();
          continue;
        }

        const fileResult = data?.results?.[0];
        statuses[index] = {
          filename: fileResult?.filename || file.name,
          status: fileResult?.status === "duplicate" ? "duplicate" : "uploaded",
          error: "",
        };
        emitProgress();

        if (onFileComplete && data?.chat && Array.isArray(data?.documents)) {
          onFileComplete(data.chat, data.documents);
        }
      } catch {
        statuses[index] = {
          filename: file.name,
          status: "error",
          error: "Network error. Please retry.",
        };
        emitProgress();
      }
    }
  };

  const workerCount = Math.min(concurrency, files.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return statuses;
};
