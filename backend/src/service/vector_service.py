import logging
import math

from pymongo.errors import PyMongoError

from src.config import MONGODB_VECTOR_INDEX, TOP_K_CHUNKS, USE_ATLAS_VECTOR_SEARCH
from src.utils.mongo_db import get_db

logger = logging.getLogger(__name__)
_fallback_logged = False


def _cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return -1.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return -1.0
    return dot / (norm_a * norm_b)


def _search_with_atlas_vector_search(
    query_embedding: list[float],
    pdf_id: str,
    top_k: int,
) -> list[str]:
    db = get_db()
    pipeline = [
        {
            "$vectorSearch": {
                "index": MONGODB_VECTOR_INDEX,
                "path": "embedding",
                "queryVector": query_embedding,
                "numCandidates": max(top_k * 10, 50),
                "limit": top_k,
                "filter": {"pdf_id": pdf_id},
            }
        },
        {
            "$project": {
                "_id": 0,
                "text": 1,
            }
        },
    ]
    results = list(db["chunks"].aggregate(pipeline))
    return [doc["text"] for doc in results if doc.get("text")]


def _search_with_cosine_fallback(
    query_embedding: list[float],
    pdf_id: str,
    top_k: int,
) -> list[str]:
    db = get_db()
    docs = db["chunks"].find(
        {"pdf_id": pdf_id},
        {"_id": 0, "text": 1, "embedding": 1},
    )

    scored: list[tuple[float, str]] = []
    for doc in docs:
        text = doc.get("text")
        embedding = doc.get("embedding")
        if not text or not embedding:
            continue
        scored.append((_cosine_similarity(query_embedding, embedding), text))

    scored.sort(key=lambda item: item[0], reverse=True)
    return [text for _, text in scored[:top_k]]


def search_similar_chunks(
    query_embedding: list[float],
    pdf_id: str,
    top_k: int = TOP_K_CHUNKS,
) -> list[str]:
    global _fallback_logged

    if USE_ATLAS_VECTOR_SEARCH:
        try:
            atlas_results = _search_with_atlas_vector_search(query_embedding, pdf_id, top_k)
            if atlas_results:
                return atlas_results
        except PyMongoError as exc:
            if not _fallback_logged:
                logger.warning(
                    "Atlas Vector Search unavailable (%s); falling back to cosine similarity.",
                    exc,
                )
                _fallback_logged = True

    return _search_with_cosine_fallback(query_embedding, pdf_id, top_k)
