from langchain_mistralai import MistralAIEmbeddings

from src.config import MISTRAL_API_KEY, MISTRAL_EMBED_MODEL

_EMBED_BATCH_SIZE = 64
_embeddings_client: MistralAIEmbeddings | None = None


def _get_embeddings_client() -> MistralAIEmbeddings:
    global _embeddings_client
    if _embeddings_client is None:
        if not MISTRAL_API_KEY:
            raise RuntimeError("MISTRAL_API_KEY environment variable is not set.")
        _embeddings_client = MistralAIEmbeddings(
            model=MISTRAL_EMBED_MODEL,
            api_key=MISTRAL_API_KEY,
        )
    return _embeddings_client


def create_embeddings(chunks: list[str]) -> list[list[float]]:
    if not chunks:
        return []

    client = _get_embeddings_client()
    all_embeddings: list[list[float]] = []

    for start in range(0, len(chunks), _EMBED_BATCH_SIZE):
        batch = chunks[start : start + _EMBED_BATCH_SIZE]
        all_embeddings.extend(client.embed_documents(batch))

    return all_embeddings


def create_query_embedding(query: str) -> list[float]:
    client = _get_embeddings_client()
    return client.embed_query(query)
