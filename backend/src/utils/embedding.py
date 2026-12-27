import logging
import time
from typing import Any

import httpx

from src.config import (
    MISTRAL_API_KEY,
    MISTRAL_EMBED_MODEL,
    MISTRAL_MAX_RETRIES,
    MISTRAL_TIMEOUT_SECONDS,
)

logger = logging.getLogger(__name__)

_MISTRAL_EMBEDDINGS_URL = "https://api.mistral.ai/v1/embeddings"
_MAX_BATCH_CHUNKS = 32
_MAX_BATCH_CHARS = 18000  # ~4.5k tokens, safely under Mistral's 16k-token request limit
_RETRY_STATUS_CODES = {429, 500, 502, 503, 504}
_MAX_RETRY_WAIT_SECONDS = 10.0

_http_client: httpx.Client | None = None


class EmbeddingServiceError(Exception):
    """Typed error raised when Mistral embeddings fail, with a safe client-facing message."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _get_http_client() -> httpx.Client:
    global _http_client
    if _http_client is None:
        if not MISTRAL_API_KEY:
            raise RuntimeError("MISTRAL_API_KEY environment variable is not set.")
        _http_client = httpx.Client(
            timeout=httpx.Timeout(MISTRAL_TIMEOUT_SECONDS, connect=10.0),
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Authorization": f"Bearer {MISTRAL_API_KEY}",
            },
        )
    return _http_client


def _build_batches(texts: list[str]) -> list[list[str]]:
    batches: list[list[str]] = []
    current_batch: list[str] = []
    current_chars = 0

    for text in texts:
        text_len = len(text)
        if current_batch and (
            len(current_batch) >= _MAX_BATCH_CHUNKS
            or current_chars + text_len > _MAX_BATCH_CHARS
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
                return min(max(float(retry_after), 0.5), _MAX_RETRY_WAIT_SECONDS)
            except ValueError:
                pass
    return min(1.5 * (2**attempt), _MAX_RETRY_WAIT_SECONDS)


def _map_http_error(status_code: int, summary: str) -> EmbeddingServiceError:
    if status_code in {401, 403}:
        return EmbeddingServiceError(
            502,
            "Mistral API authentication failed. Please check MISTRAL_API_KEY on the server.",
        )
    if status_code == 429:
        return EmbeddingServiceError(
            429,
            "AI embedding service is rate-limited. Please wait a moment and try again.",
        )
    if status_code in {400, 404, 422}:
        return EmbeddingServiceError(
            502,
            "Embedding request was rejected by Mistral. Please check MISTRAL_EMBED_MODEL.",
        )
    return EmbeddingServiceError(
        502,
        "Failed to process document embeddings. Please try again.",
    )


def _embed_batch(client: httpx.Client, batch: list[str]) -> list[list[float]]:
    max_attempts = max(1, MISTRAL_MAX_RETRIES + 1)

    for attempt in range(max_attempts):
        try:
            response = client.post(
                _MISTRAL_EMBEDDINGS_URL,
                json={"model": MISTRAL_EMBED_MODEL, "input": batch},
            )
        except httpx.TimeoutException as exc:
            logger.warning("Mistral embeddings timeout (attempt %d/%d): %s", attempt + 1, max_attempts, exc)
            if attempt + 1 < max_attempts:
                time.sleep(_retry_delay(None, attempt))
                continue
            raise EmbeddingServiceError(
                504,
                "AI embedding service timed out. Please try again.",
            ) from exc
        except httpx.HTTPError as exc:
            logger.warning("Mistral embeddings transport error (attempt %d/%d): %s", attempt + 1, max_attempts, exc)
            if attempt + 1 < max_attempts:
                time.sleep(_retry_delay(None, attempt))
                continue
            raise EmbeddingServiceError(
                502,
                "Could not reach the AI embedding service. Please try again.",
            ) from exc

        if response.status_code == 200:
            payload: dict[str, Any] = response.json()
            data = payload.get("data")
            if not isinstance(data, list) or len(data) != len(batch):
                logger.error(
                    "Mistral embeddings returned unexpected payload: expected %d items, got %s",
                    len(batch),
                    len(data) if isinstance(data, list) else type(data).__name__,
                )
                raise EmbeddingServiceError(
                    502,
                    "AI embedding service returned an invalid response.",
                )
            sorted_items = sorted(
                enumerate(data),
                key=lambda pair: pair[1].get("index", pair[0]),
            )
            return [[float(v) for v in item["embedding"]] for _, item in sorted_items]

        summary = _extract_error_summary(response)
        logger.error(
            "Mistral embeddings HTTP %s (model=%s, batch=%d, attempt %d/%d): %s",
            response.status_code,
            MISTRAL_EMBED_MODEL,
            len(batch),
            attempt + 1,
            max_attempts,
            summary,
        )

        if response.status_code in _RETRY_STATUS_CODES and attempt + 1 < max_attempts:
            time.sleep(_retry_delay(response, attempt))
            continue

        raise _map_http_error(response.status_code, summary)

    raise EmbeddingServiceError(502, "Failed to process document embeddings. Please try again.")


def create_embeddings(chunks: list[str]) -> list[list[float]]:
    if not chunks:
        return []

    client = _get_http_client()
    all_embeddings: list[list[float]] = []

    # Sequential batches avoid tripping Mistral's 1-req/sec free-tier rate limit
    for batch in _build_batches(chunks):
        all_embeddings.extend(_embed_batch(client, batch))

    return all_embeddings


def create_query_embedding(query: str) -> list[float]:
    results = create_embeddings([query])
    if not results:
        raise EmbeddingServiceError(502, "Failed to embed search query.")
    return results[0]
