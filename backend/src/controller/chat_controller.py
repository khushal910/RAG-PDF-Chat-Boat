import logging

from fastapi import HTTPException, status
from pymongo.errors import PyMongoError

from src.config import CHAT_HISTORY_LIMIT, MAX_MESSAGE_LENGTH
from src.service.ai_service import AIServiceError, generate_ai_response
from src.service.vector_service import search_similar_chunks_across_pdfs
from src.utils.embedding import EmbeddingServiceError, create_query_embedding
from src.utils.mongo_db import get_chat, get_chat_messages, save_chat_message_pair

logger = logging.getLogger(__name__)
_NOT_FOUND_ANSWER = "I could not find this in the PDF."


def _build_sources(chunks: list[dict], filename_map: dict[str, str]) -> list[dict]:
    seen: set[tuple[str, int]] = set()
    sources: list[dict] = []
    for chunk in chunks:
        pid = str(chunk.get("pdf_id") or "")
        page = chunk.get("page_number")
        if page is None:
            continue
        key = (pid, int(page))
        if key in seen:
            continue
        seen.add(key)
        sources.append(
            {
                "pdf_id": pid,
                "filename": filename_map.get(pid, "Document.pdf"),
                "page": int(page),
                "score": round(float(chunk.get("score", 0.0)), 3),
            }
        )
    sources.sort(key=lambda item: (item["filename"].lower(), item["page"]))
    return sources


def chat_controller(chat_id: str, message: str, current_user: dict) -> dict:
    user_id = current_user["user_id"]
    clean_message = (message or "").strip()
    clean_chat_id = (chat_id or "").strip()

    if not clean_chat_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Chat ID is required.")

    if not clean_message:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message cannot be empty.")

    if len(clean_message) > MAX_MESSAGE_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Message exceeds the {MAX_MESSAGE_LENGTH}-character limit.",
        )

    try:
        chat, attached_docs = get_chat(clean_chat_id, user_id)
    except PyMongoError as exc:
        logger.error("Chat lookup error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not chat:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Chat not found. Please upload a PDF to start a new chat.",
        )

    if not attached_docs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Attach or upload at least one PDF in this chat before asking a question.",
        )

    pdf_ids = [doc["pdf_id"] for doc in attached_docs]
    filename_map = {doc["pdf_id"]: doc.get("filename", "Document.pdf") for doc in attached_docs}

    try:
        history = get_chat_messages(clean_chat_id, user_id, limit=CHAT_HISTORY_LIMIT)
        query_embedding = create_query_embedding(clean_message)
        similar_chunks = search_similar_chunks_across_pdfs(
            query_embedding,
            pdf_ids,
            user_id,
            chat_id=clean_chat_id,
        )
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

    # Strictly keep only chunks belonging to PDFs owned by this exact (user_id, chat_id)
    similar_chunks = [
        chunk for chunk in similar_chunks if str(chunk.get("pdf_id") or "") in filename_map
    ]
    for chunk in similar_chunks:
        chunk["filename"] = filename_map[str(chunk["pdf_id"])]

    if not similar_chunks:
        ai_answer = _NOT_FOUND_ANSWER
        sources: list[dict] = []
    else:
        sources = _build_sources(similar_chunks, filename_map)
        try:
            ai_answer = generate_ai_response(
                similar_chunks,
                clean_message,
                history=history,
                pdf_count=len(attached_docs),
            )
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
        save_chat_message_pair(user_id, clean_chat_id, clean_message, ai_answer, sources=sources)
    except PyMongoError as exc:
        logger.error("Chat save error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Failed to save chat history. Please try again.",
        ) from exc

    return {
        "message": ai_answer,
        "chat_id": clean_chat_id,
        "pdf_id": clean_chat_id,
        "sources": sources,
    }
