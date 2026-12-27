from fastapi import HTTPException

from src.config import CHAT_HISTORY_LIMIT
from src.service.ai_service import generate_ai_response
from src.service.vector_service import search_similar_chunks
from src.utils.embedding import create_query_embedding
from src.utils.mongo_db import get_document, get_messages, save_message


async def chat_controller(request):
    message = (request.message or "").strip()
    pdf_id = (request.pdf_id or "").strip()

    if not pdf_id:
        raise HTTPException(status_code=400, detail="pdf_id is required.")
    if not message:
        raise HTTPException(status_code=400, detail="Message cannot be empty.")

    try:
        document = get_document(pdf_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Database error: {exc}") from exc

    if not document:
        raise HTTPException(status_code=404, detail="PDF not found. Please upload it again.")

    try:
        history = get_messages(pdf_id, limit=CHAT_HISTORY_LIMIT)
        query_embedding = create_query_embedding(message)
        similar_chunks = search_similar_chunks(query_embedding, pdf_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to search document context: {exc}") from exc

    context = "\n\n".join(similar_chunks)

    try:
        ai_answer = generate_ai_response(context, message, history=history)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI generation failed: {exc}") from exc

    try:
        save_message(pdf_id, "user", message)
        save_message(pdf_id, "assistant", ai_answer)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Failed to save chat history: {exc}") from exc

    return {
        "message": ai_answer,
        "pdf_id": pdf_id,
    }
