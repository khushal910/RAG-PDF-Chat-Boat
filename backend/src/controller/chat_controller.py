import logging

from fastapi import HTTPException, status
from pymongo.errors import PyMongoError

from src.config import CHAT_HISTORY_LIMIT
from src.service.ai_service import AIServiceError, generate_ai_response
from src.service.vector_service import search_similar_chunks
from src.utils.embedding import EmbeddingServiceError, create_query_embedding
from src.utils.mongo_db import get_document, get_messages, save_message_pair

logger = logging.getLogger(__name__)
_NOT_FOUND_ANSWER = "I could not find this in the PDF."


def _build_sources(chunks: list[dict]) -> list[dict]:
    seen_pages: set[int] = set()
    sources: list[dict] = []
    for chunk in chunks:
        page = chunk.get("page_number")
        if page is None or page in seen_pages:
            continue
        seen_pages.add(page)
        sources.append(
            {
                "page": int(page),
                "score": round(float(chunk.get("score", 0.0)), 3),
            }
        )
    sources.sort(key=lambda item: item["page"])
    return sources


def chat_controller(pdf_id: str, message: str, current_user: dict) -> dict:
    user_id = current_user["user_id"]
    clean_message = (message or "").strip()
    clean_pdf_id = (pdf_id or "").strip()

    if not clean_message:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message cannot be empty.")

    try:
        document = get_document(clean_pdf_id, user_id)
    except PyMongoError as exc:
        logger.error("Chat document lookup error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not document:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="PDF not found. Please upload it again.",
        )

    try:
        history = get_messages(clean_pdf_id, user_id, limit=CHAT_HISTORY_LIMIT)
        query_embedding = create_query_embedding(clean_message)
        similar_chunks = search_similar_chunks(query_embedding, clean_pdf_id, user_id)
    except RuntimeError as exc:
        logger.error("Chat search config error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="AI service is misconfigured.",
        ) from exc
    except EmbeddingServiceError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc
    except Exception as exc:
        logger.error("Chat retrieval error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to search document context. Please try again.",
        ) from exc

    if not similar_chunks:
        ai_answer = _NOT_FOUND_ANSWER
        sources: list[dict] = []
    else:
        sources = _build_sources(similar_chunks)
        try:
            ai_answer = generate_ai_response(similar_chunks, clean_message, history=history)
        except RuntimeError as exc:
            logger.error("Chat LLM config error: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="AI service is misconfigured.",
            ) from exc
        except AIServiceError as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail=exc.detail,
            ) from exc
        except Exception as exc:
            logger.error("Chat LLM error: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="AI answer generation failed. Please try again.",
            ) from exc

        if ai_answer.strip().rstrip(".") == _NOT_FOUND_ANSWER.rstrip("."):
            sources = []

    try:
        save_message_pair(user_id, clean_pdf_id, clean_message, ai_answer, sources=sources)
    except PyMongoError as exc:
        logger.error("Chat save error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Failed to save chat history. Please try again.",
        ) from exc

    return {
        "message": ai_answer,
        "pdf_id": clean_pdf_id,
        "sources": sources,
    }
