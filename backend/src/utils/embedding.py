from concurrent.futures import ThreadPoolExecutor

from langchain_mistralai import MistralAIEmbeddings

from src.config import (
    MISTRAL_API_KEY,
    MISTRAL_EMBED_MODEL,
    MISTRAL_MAX_RETRIES,
    MISTRAL_TIMEOUT_SECONDS,
)

_EMBED_BATCH_SIZE = 64
_MAX_PARALLEL_BATCHES = 3
_embeddings_client: MistralAIEmbeddings | None = None


def _get_embeddings_client() -> MistralAIEmbeddings:
    global _embeddings_client
    if _embeddings_client is None:
        if not MISTRAL_API_KEY:
            raise RuntimeError("MISTRAL_API_KEY environment variable is not set.")
        _embeddings_client = MistralAIEmbeddings(
            model=MISTRAL_EMBED_MODEL,
            api_key=MISTRAL_API_KEY,
            timeout=MISTRAL_TIMEOUT_SECONDS,
            max_retries=MISTRAL_MAX_RETRIES,
        )
    return _embeddings_client


def create_embeddings(chunks: list[str]) -> list[list[float]]:
    if not chunks:
        return []

    client = _get_embeddings_client()
    batches = [
        chunks[start : start + _EMBED_BATCH_SIZE]
        for start in range(0, len(chunks), _EMBED_BATCH_SIZE)
    ]

    if len(batches) == 1:
        return client.embed_documents(batches[0])

    workers = min(_MAX_PARALLEL_BATCHES, len(batches))
    all_embeddings: list[list[float]] = []
    with ThreadPoolExecutor(max_workers=workers) as executor:
        for batch_result in executor.map(client.embed_documents, batches):
            all_embeddings.extend(batch_result)

    return all_embeddings


def create_query_embedding(query: str) -> list[float]:
    client = _get_embeddings_client()
    return client.embed_query(query)
