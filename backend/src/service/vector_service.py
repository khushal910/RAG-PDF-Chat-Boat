import logging
import math
from typing import Any

from pymongo.errors import PyMongoError

from src.config import (
    MIN_SIMILARITY_SCORE,
    MONGODB_VECTOR_INDEX,
    TOP_K_CHUNKS,
    USE_ATLAS_VECTOR_SEARCH,
)
from src.utils.mongo_db import get_db

logger = logging.getLogger(__name__)
_fallback_logged = False
_FALLBACK_MAX_CHUNKS = 1000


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
    user_id: str,
    top_k: int,
) -> list[dict[str, Any]]:
    db = get_db()
    pipeline = [
        {
            "$vectorSearch": {
                "index": MONGODB_VECTOR_INDEX,
                "path": "embedding",
                "queryVector": query_embedding,
                "numCandidates": max(top_k * 12, 60),
                "limit": top_k,
                "filter": {
                    "$and": [
                        {"pdf_id": pdf_id},
                        {"user_id": user_id},
                    ]
                },
            }
        },
        {
            "$project": {
                "_id": 0,
                "text": 1,
                "page_number": 1,
                "chunk_index": 1,
                "score": {"$meta": "vectorSearchScore"},
            }
        },
    ]
    return [doc for doc in db["chunks"].aggregate(pipeline) if doc.get("text")]


def _search_with_cosine_fallback(
    query_embedding: list[float],
    pdf_id: str,
    user_id: str,
    top_k: int,
) -> list[dict[str, Any]]:
    db = get_db()
    docs = (
        db["chunks"]
        .find(
            {"pdf_id": pdf_id, "user_id": user_id},
            {"_id": 0, "text": 1, "embedding": 1, "page_number": 1, "chunk_index": 1},
        )
        .limit(_FALLBACK_MAX_CHUNKS)
    )

    scored: list[dict[str, Any]] = []
    for doc in docs:
        text = doc.get("text")
        embedding = doc.get("embedding")
        if not text or not embedding:
            continue
        score = _cosine_similarity(query_embedding, embedding)
        scored.append(
            {
                "text": text,
                "page_number": doc.get("page_number"),
                "chunk_index": doc.get("chunk_index", 0),
                "score": score,
            }
        )

    scored.sort(key=lambda item: item["score"], reverse=True)
    return scored[:top_k]


def search_similar_chunks(
    query_embedding: list[float],
    pdf_id: str,
    user_id: str,
    top_k: int = TOP_K_CHUNKS,
    min_score: float = MIN_SIMILARITY_SCORE,
) -> list[dict[str, Any]]:
    global _fallback_logged

    results: list[dict[str, Any]] = []
    if USE_ATLAS_VECTOR_SEARCH:
        try:
            results = _search_with_atlas_vector_search(query_embedding, pdf_id, user_id, top_k)
        except PyMongoError as exc:
            if not _fallback_logged:
                logger.warning(
                    "Atlas Vector Search unavailable (%s); falling back to cosine similarity.",
                    exc,
                )
                _fallback_logged = True

    if not results:
        results = _search_with_cosine_fallback(query_embedding, pdf_id, user_id, top_k)

    # Filter out low-relevance matches so the model doesn't hallucinate from noise
    if min_score > 0:
        results = [item for item in results if float(item.get("score", 0.0)) >= min_score]

    return results
