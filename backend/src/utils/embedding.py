import logging
import math
import threading
import time
from typing import Any

import httpx

from src.config import (
    AI_MAX_RETRIES,
    AI_PROVIDER,
    AI_TIMEOUT_SECONDS,
    EMBEDDING_DIMENSIONS,
    GEMINI_API_KEY,
    GEMINI_EMBED_MODEL,
    MISTRAL_API_KEY,
    MISTRAL_EMBED_MODEL,
)

logger = logging.getLogger(__name__)

_GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
_MISTRAL_EMBEDDINGS_URL = "https://api.mistral.ai/v1/embeddings"

_GEMINI_MAX_BATCH_CHUNKS = 100
_GEMINI_MAX_BATCH_CHARS = 60000
_MISTRAL_MAX_BATCH_CHUNKS = 32
_MISTRAL_MAX_BATCH_CHARS = 18000
_RETRY_STATUS_CODES = {429, 500, 502, 503, 504}
_MAX_RETRY_WAIT_SECONDS = 10.0

_http_clients: dict[str, httpx.Client] = {}
_client_lock = threading.Lock()


class EmbeddingServiceError(Exception):
    """Typed error raised when embeddings fail, with a safe client-facing message."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _l2_normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm == 0.0:
        return vector
    return [v / norm for v in vector]


def _get_http_client(provider: str) -> httpx.Client:
    existing = _http_clients.get(provider)
    if existing is not None:
        return existing

    with _client_lock:
        existing = _http_clients.get(provider)
        if existing is not None:
            return existing

        if provider == "gemini":
            if not GEMINI_API_KEY:
                raise RuntimeError("GEMINI_API_KEY environment variable is not set.")
            headers = {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-goog-api-key": GEMINI_API_KEY,
            }
        else:
            if not MISTRAL_API_KEY:
                raise RuntimeError("MISTRAL_API_KEY environment variable is not set.")
            headers = {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Authorization": f"Bearer {MISTRAL_API_KEY}",
            }

        client = httpx.Client(
            timeout=httpx.Timeout(AI_TIMEOUT_SECONDS, connect=10.0),
            headers=headers,
            follow_redirects=False,
        )
        _http_clients[provider] = client
        return client


def _build_batches(texts: list[str], provider: str = AI_PROVIDER) -> list[list[str]]:
    max_chunks = _GEMINI_MAX_BATCH_CHUNKS if provider == "gemini" else _MISTRAL_MAX_BATCH_CHUNKS
    max_chars = _GEMINI_MAX_BATCH_CHARS if provider == "gemini" else _MISTRAL_MAX_BATCH_CHARS
    batches: list[list[str]] = []
    current_batch: list[str] = []
    current_chars = 0

    for text in texts:
        text_len = len(text)
        if current_batch and (
            len(current_batch) >= max_chunks
            or current_chars + text_len > max_chars
        ):
            batches.append(current_batch)
            current_batch = []
            current_chars = 0
        current_batch.append(text)
        current_chars += text_len

    if current_batch:
        batches.append(current_batch)
    return batches


def _extract_error_summary(response: httpx.Response) -> str:
    try:
        payload = response.json()
        if isinstance(payload, dict):
            msg = payload.get("message") or payload.get("error") or payload.get("detail")
            if isinstance(msg, dict):
                msg = msg.get("message") or str(msg)
            if msg:
                return str(msg)[:240]
    except Exception:
        pass
    return (response.text or "")[:240]


def _retry_delay(response: httpx.Response | None, attempt: int) -> float:
    if response is not None:
        retry_after = response.headers.get("Retry-After", "").strip()
        if retry_after:
            try:
                parsed = float(retry_after)
                if math.isfinite(parsed):
                    return min(max(parsed, 0.5), _MAX_RETRY_WAIT_SECONDS)
            except ValueError:
                pass
    return min(1.5 * (2**attempt), _MAX_RETRY_WAIT_SECONDS)


def _map_http_error(provider: str, status_code: int) -> EmbeddingServiceError:
    if status_code == 402:
        return EmbeddingServiceError(
            502,
            "AI embedding service requires an active billing plan on the server.",
        )
    if status_code in {401, 403}:
        return EmbeddingServiceError(
            502,
            "AI embedding service authentication failed on the server.",
        )
    if status_code == 429:
        return EmbeddingServiceError(
            429,
            "AI embedding service is rate-limited. Please wait a moment and try again.",
        )
    if status_code in {400, 404, 422}:
        return EmbeddingServiceError(
            502,
            "Embedding request was rejected by the AI service.",
        )
    return EmbeddingServiceError(
        502,
        "Failed to process document embeddings. Please try again.",
    )


def _request_with_retry(
    provider: str,
    model: str,
    url: str,
    body: dict[str, Any],
    batch_size: int,
) -> dict[str, Any]:
    client = _get_http_client(provider)
    max_attempts = max(1, AI_MAX_RETRIES + 1)

    for attempt in range(max_attempts):
        try:
            response = client.post(url, json=body)
        except httpx.TimeoutException as exc:
            logger.warning(
                "%s embeddings timeout (attempt %d/%d): %s",
                provider.title(),
                attempt + 1,
                max_attempts,
                exc,
            )
            if attempt + 1 < max_attempts:
                time.sleep(_retry_delay(None, attempt))
                continue
            raise EmbeddingServiceError(
                504,
                "AI embedding service timed out. Please try again.",
            ) from exc
        except httpx.HTTPError as exc:
            logger.warning(
                "%s embeddings transport error (attempt %d/%d): %s",
                provider.title(),
                attempt + 1,
                max_attempts,
                exc,
            )
            if attempt + 1 < max_attempts:
                time.sleep(_retry_delay(None, attempt))
                continue
            raise EmbeddingServiceError(
                502,
                "Could not reach the AI embedding service. Please try again.",
            ) from exc

        if response.status_code == 200:
            return response.json()

        summary = _extract_error_summary(response)
        logger.error(
            "%s embeddings HTTP %s (model=%s, batch=%d, attempt %d/%d): %s",
            provider.title(),
            response.status_code,
            model,
            batch_size,
            attempt + 1,
            max_attempts,
            summary,
        )

        if response.status_code in _RETRY_STATUS_CODES and attempt + 1 < max_attempts:
            time.sleep(_retry_delay(response, attempt))
            continue

        raise _map_http_error(provider, response.status_code)

    raise EmbeddingServiceError(502, "Failed to process document embeddings. Please try again.")


def _validate_vector(raw_values: Any, provider: str) -> list[float]:
    if not isinstance(raw_values, list) or len(raw_values) != EMBEDDING_DIMENSIONS:
        logger.error(
            "%s embeddings returned invalid vector length: expected %d, got %s",
            provider.title(),
            EMBEDDING_DIMENSIONS,
            len(raw_values) if isinstance(raw_values, list) else type(raw_values).__name__,
        )
        raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")

    vector: list[float] = []
    for v in raw_values:
        if isinstance(v, bool):
            logger.error("%s embeddings returned boolean component in vector.", provider.title())
            raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")
        try:
            f = float(v)
        except (TypeError, ValueError) as exc:
            logger.error("%s embeddings returned non-numeric component in vector.", provider.title())
            raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.") from exc
        if not math.isfinite(f):
            logger.error("%s embeddings returned non-finite component in vector.", provider.title())
            raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")
        vector.append(f)
    return vector


def _embed_batch_gemini(batch: list[str], task_type: str) -> list[list[float]]:
    url = f"{_GEMINI_API_BASE}/{GEMINI_EMBED_MODEL}:batchEmbedContents"
    body = {
        "requests": [
            {
                "model": f"models/{GEMINI_EMBED_MODEL}",
                "content": {"parts": [{"text": text}]},
                "taskType": task_type,
                "outputDimensionality": EMBEDDING_DIMENSIONS,
            }
            for text in batch
        ]
    }
    payload = _request_with_retry("gemini", GEMINI_EMBED_MODEL, url, body, len(batch))
    embeddings = payload.get("embeddings") if isinstance(payload, dict) else None
    if not isinstance(embeddings, list) or len(embeddings) != len(batch):
        logger.error(
            "Gemini embeddings returned unexpected payload: expected %d items, got %s",
            len(batch),
            len(embeddings) if isinstance(embeddings, list) else type(embeddings).__name__,
        )
        raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")

    # Truncated Matryoshka vectors (e.g. 1024-dim from 3072-dim) should be L2-normalized for cosine search
    results: list[list[float]] = []
    for item in embeddings:
        if not isinstance(item, dict):
            logger.error("Gemini embeddings returned non-dict item: %s", type(item).__name__)
            raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")
        results.append(_l2_normalize(_validate_vector(item.get("values"), "gemini")))
    return results


def _embed_batch_mistral(batch: list[str]) -> list[list[float]]:
    body = {"model": MISTRAL_EMBED_MODEL, "input": batch}
    payload = _request_with_retry("mistral", MISTRAL_EMBED_MODEL, _MISTRAL_EMBEDDINGS_URL, body, len(batch))
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list) or len(data) != len(batch):
        logger.error(
            "Mistral embeddings returned unexpected payload: expected %d items, got %s",
            len(batch),
            len(data) if isinstance(data, list) else type(data).__name__,
        )
        raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")

    if not all(isinstance(item, dict) for item in data):
        logger.error("Mistral embeddings returned non-dict item in response payload.")
        raise EmbeddingServiceError(502, "AI embedding service returned an invalid response.")

    sorted_items = sorted(
        enumerate(data),
        key=lambda pair: pair[1]["index"] if isinstance(pair[1].get("index"), int) else pair[0],
    )
    return [_validate_vector(item.get("embedding"), "mistral") for _, item in sorted_items]


def create_embeddings(chunks: list[str]) -> list[list[float]]:
    if not chunks:
        return []

    all_embeddings: list[list[float]] = []
    # Larger Gemini batches (up to 100 chunks) cut HTTP round trips by 2-3x while staying rate-limit friendly
    for batch in _build_batches(chunks, provider=AI_PROVIDER):
        if AI_PROVIDER == "gemini":
            all_embeddings.extend(_embed_batch_gemini(batch, task_type="RETRIEVAL_DOCUMENT"))
        else:
            all_embeddings.extend(_embed_batch_mistral(batch))
    return all_embeddings


def create_query_embedding(query: str) -> list[float]:
    if not query:
        raise EmbeddingServiceError(400, "Query cannot be empty.")

    if AI_PROVIDER == "gemini":
        results = _embed_batch_gemini([query], task_type="RETRIEVAL_QUERY")
    else:
        results = _embed_batch_mistral([query])

    if not results:
        raise EmbeddingServiceError(502, "Failed to embed search query.")
    return results[0]
