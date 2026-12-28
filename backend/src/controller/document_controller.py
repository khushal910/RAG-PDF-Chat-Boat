import logging
import re

from fastapi import HTTPException, status
from pymongo.errors import PyMongoError

from src.utils.mongo_db import (
    clear_document_messages,
    delete_document,
    get_document,
    get_messages,
    list_documents,
    rename_document,
)

logger = logging.getLogger(__name__)
_INVALID_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*]')
_DEFAULT_DETAIL_MESSAGE_LIMIT = 200


def _sanitize_title(raw_title: str) -> str:
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", "", (raw_title or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Document name cannot be empty.",
        )
    if _INVALID_FILENAME_CHARS_RE.search(cleaned):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='Document name cannot contain < > : " / \\ | ? * characters.',
        )
    return cleaned[:160]


def list_pdfs_controller(
    current_user: dict,
    limit: int = 50,
    search: str = "",
    chat_id: str = "",
) -> dict:
    try:
        documents = list_documents(
            current_user["user_id"],
            limit=limit,
            search=search,
            chat_id=chat_id,
        )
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
        messages = get_messages(pdf_id, user_id, limit=_DEFAULT_DETAIL_MESSAGE_LIMIT)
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


def rename_pdf_controller(pdf_id: str, filename: str, current_user: dict) -> dict:
    clean_title = _sanitize_title(filename)
    try:
        updated = rename_document(pdf_id, current_user["user_id"], clean_title)
    except PyMongoError as exc:
        logger.error("Rename PDF DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PDF not found.")

    return {"document": updated}


def clear_pdf_messages_controller(pdf_id: str, current_user: dict) -> dict:
    try:
        deleted_count = clear_document_messages(pdf_id, current_user["user_id"])
    except PyMongoError as exc:
        logger.error("Clear messages DB error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is temporarily unavailable.",
        ) from exc

    if deleted_count is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="PDF not found.")

    return {
        "message": "Chat history cleared.",
        "pdf_id": pdf_id,
        "deleted_messages": deleted_count,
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
