import logging

from fastapi import HTTPException, status
from pymongo.errors import PyMongoError

from src.utils.mongo_db import delete_document, get_document, get_messages, list_documents

logger = logging.getLogger(__name__)


def list_pdfs_controller(current_user: dict, limit: int = 50) -> dict:
    try:
        documents = list_documents(current_user["user_id"], limit=limit)
    except PyMongoError as exc:
        logger.error("List PDFs DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    return {"documents": documents}


def get_pdf_detail_controller(pdf_id: str, current_user: dict) -> dict:
    user_id = current_user["user_id"]
    try:
        document = get_document(pdf_id, user_id)
        if not document:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PDF not found.")
        messages = get_messages(pdf_id, user_id)
    except HTTPException:
        raise
    except PyMongoError as exc:
        logger.error("Get PDF detail DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    return {
        "document": document,
        "messages": messages,
    }


def delete_pdf_controller(pdf_id: str, current_user: dict) -> dict:
    try:
        deleted = delete_document(pdf_id, current_user["user_id"])
    except PyMongoError as exc:
        logger.error("Delete PDF DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PDF not found.")

    return {"message": "PDF and chat history deleted successfully.", "pdf_id": pdf_id}
