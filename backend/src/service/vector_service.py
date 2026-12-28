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
_FALLBACK_MAX_CHUNKS = 2000


def _cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return -1.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return -1.0
    return dot / (norm_a * norm_b)


def _dynamic_top_k(pdf_count: int, requested_top_k: int) -> int:
    if pdf_count <= 1:
        return requested_top_k
    if pdf_count <= 3:
        return max(requested_top_k, 8)
    return max(requested_top_k, 10)


def _select_balanced_chunks(
    candidates: list[dict[str, Any]],
    pdf_ids: list[str],
    top_k: int,
) -> list[dict[str, Any]]:
    """Gives each attached PDF with qualifying matches representation before filling remaining slots by score."""
    if len(pdf_ids) <= 1 or len(candidates) <= top_k:
        return candidates[:top_k]

    sorted_all = sorted(candidates, key=lambda item: float(item.get("score", 0.0)), reverse=True)
    by_pdf: dict[str, list[dict[str, Any]]] = {}
    for item in sorted_all:
        pid = str(item.get("pdf_id") or "")
        by_pdf.setdefault(pid, []).append(item)

    selected: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int]] = set()

    # Round 1: pick the single best chunk from each PDF that met min_score
    for pid in pdf_ids:
        group = by_pdf.get(pid)
        if not group:
            continue
        best = group[0]
        key = (pid, int(best.get("chunk_index", 0)))
        if key not in seen_keys:
            selected.append(best)
            seen_keys.add(key)
        if len(selected) >= top_k:
            return sorted(selected, key=lambda item: float(item.get("score", 0.0)), reverse=True)

    # Round 2: fill remaining slots with highest overall scores
    for item in sorted_all:
        key = (str(item.get("pdf_id") or ""), int(item.get("chunk_index", 0)))
        if key in seen_keys:
            continue
        selected.append(item)
        seen_keys.add(key)
        if len(selected) >= top_k:
            break

    return sorted(selected, key=lambda item: float(item.get("score", 0.0)), reverse=True)


def _search_with_atlas_vector_search(
    query_embedding: list[float],
    pdf_ids: list[str],
    user_id: str,
    candidate_limit: int,
) -> list[dict[str, Any]]:
    db = get_db()
    pdf_filter: dict[str, Any] = (
        {"pdf_id": pdf_ids[0]} if len(pdf_ids) == 1 else {"pdf_id": {"$in": pdf_ids}}
    )
    pipeline = [
        {
            "$vectorSearch": {
                "index": MONGODB_VECTOR_INDEX,
                "path": "embedding",
                "queryVector": query_embedding,
                "numCandidates": max(candidate_limit * 10, 80),
                "limit": candidate_limit,
                "filter": {
                    "$and": [
                        pdf_filter,
                        {"user_id": user_id},
                    ]
                },
            }
        },
        {
            "$project": {
                "_id": 0,
                "pdf_id": 1,
                "chat_id": 1,
                "chat_ids": 1,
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
    pdf_ids: list[str],
    user_id: str,
    candidate_limit: int,
    chat_id: str,
) -> list[dict[str, Any]]:
    db = get_db()
    query_filter: dict[str, Any] = (
        {"pdf_id": pdf_ids[0], "user_id": user_id}
        if len(pdf_ids) == 1
        else {"pdf_id": {"$in": pdf_ids}, "user_id": user_id}
    )
    query_filter["$or"] = [
        {"chat_ids": chat_id},
        {"chat_id": chat_id},
    ]
    docs = (
        db["chunks"]
        .find(
            query_filter,
            {
                "_id": 0,
                "pdf_id": 1,
                "chat_id": 1,
                "chat_ids": 1,
                "text": 1,
                "embedding": 1,
                "page_number": 1,
                "chunk_index": 1,
            },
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
                "pdf_id": doc.get("pdf_id", ""),
                "chat_id": doc.get("chat_id"),
                "chat_ids": doc.get("chat_ids"),
                "text": text,
                "page_number": doc.get("page_number"),
                "chunk_index": doc.get("chunk_index", 0),
                "score": score,
            }
        )

    scored.sort(key=lambda item: item["score"], reverse=True)
    return scored[:candidate_limit]


def search_similar_chunks_across_pdfs(
    query_embedding: list[float],
    pdf_ids: list[str],
    user_id: str,
    top_k: int = TOP_K_CHUNKS,
    min_score: float = MIN_SIMILARITY_SCORE,
    chat_id: str | None = None,
) -> list[dict[str, Any]]:
    global _fallback_logged

    unique_ids = list(dict.fromkeys([pid for pid in pdf_ids if pid]))
    clean_chat_id = (chat_id or "").strip()
    if not unique_ids or not clean_chat_id:
        return []
    allowed_pdf_set = set(unique_ids)

    effective_top_k = _dynamic_top_k(len(unique_ids), top_k)
    candidate_limit = effective_top_k * (2 if len(unique_ids) > 1 else 1)

    atlas_succeeded = False
    results: list[dict[str, Any]] = []
    if USE_ATLAS_VECTOR_SEARCH:
        try:
            results = _search_with_atlas_vector_search(
                query_embedding, unique_ids, user_id, candidate_limit
            )
            atlas_succeeded = True
        except PyMongoError as exc:
            if not _fallback_logged:
                logger.warning(
                    "Atlas Vector Search unavailable (%s); falling back to cosine similarity.",
                    exc,
                )
                _fallback_logged = True

    if not atlas_succeeded:
        results = _search_with_cosine_fallback(
            query_embedding, unique_ids, user_id, candidate_limit, chat_id=clean_chat_id
        )

    # Defense-in-depth: strictly enforce both pdf_id membership and chat_ids membership
    def _belongs_to_chat(item: dict[str, Any]) -> bool:
        cids = item.get("chat_ids")
        if isinstance(cids, list) and clean_chat_id in cids:
            return True
        return item.get("chat_id") == clean_chat_id

    results = [
        item
        for item in results
        if str(item.get("pdf_id") or "") in allowed_pdf_set and _belongs_to_chat(item)
    ]

    if min_score > 0:
        results = [item for item in results if float(item.get("score", 0.0)) >= min_score]

    return _select_balanced_chunks(results, unique_ids, effective_top_k)


def search_similar_chunks(
    query_embedding: list[float],
    pdf_id: str,
    user_id: str,
    top_k: int = TOP_K_CHUNKS,
    min_score: float = MIN_SIMILARITY_SCORE,
    chat_id: str | None = None,
) -> list[dict[str, Any]]:
    scoped_chat_id = (chat_id or pdf_id or "").strip()
    return search_similar_chunks_across_pdfs(
        query_embedding=query_embedding,
        pdf_ids=[pdf_id],
        user_id=user_id,
        top_k=top_k,
        min_score=min_score,
        chat_id=scoped_chat_id,
    )
