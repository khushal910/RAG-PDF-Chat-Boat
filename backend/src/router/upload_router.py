from fastapi import APIRouter, Depends, File, Path, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field

from src.config import MAX_MESSAGE_LENGTH
from src.controller.chat_controller import chat_controller
from src.controller.document_controller import (
    clear_pdf_messages_controller,
    delete_pdf_controller,
    get_pdf_detail_controller,
    list_pdfs_controller,
    rename_pdf_controller,
)
from src.controller.upload_controller import upload_pdf_controller
from src.utils.auth_dep import get_current_user
from src.utils.rate_limit import limiter
from src.utils.security import require_csrf_header

UUID_PATTERN = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"

router = APIRouter()


@router.post("/upload")
@limiter.limit("10/hour")
def get_pdf(
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return upload_pdf_controller(file, current_user)


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=MAX_MESSAGE_LENGTH)
    pdf_id: str = Field(..., pattern=UUID_PATTERN)


@router.post("/chat")
@limiter.limit("25/minute")
def chat_with_pdf(
    payload: ChatRequest,
    request: Request,
    response: Response,
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return chat_controller(payload.pdf_id, payload.message, current_user)


class RenamePdfRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=160)


@router.get("/pdfs")
@limiter.limit("60/minute")
def list_pdfs(
    request: Request,
    response: Response,
    limit: int = Query(default=50, ge=1, le=100),
    q: str = Query(default="", max_length=120),
    current_user: dict = Depends(get_current_user),
):
    return list_pdfs_controller(current_user, limit=limit, search=q)


@router.get("/pdfs/{pdf_id}")
@limiter.limit("60/minute")
def get_pdf_detail(
    request: Request,
    response: Response,
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
):
    return get_pdf_detail_controller(pdf_id, current_user)


@router.patch("/pdfs/{pdf_id}")
@limiter.limit("30/minute")
def rename_pdf(
    payload: RenamePdfRequest,
    request: Request,
    response: Response,
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return rename_pdf_controller(pdf_id, payload.filename, current_user)


@router.delete("/pdfs/{pdf_id}/messages")
@limiter.limit("30/minute")
def clear_pdf_messages(
    request: Request,
    response: Response,
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return clear_pdf_messages_controller(pdf_id, current_user)


@router.delete("/pdfs/{pdf_id}")
@limiter.limit("30/minute")
def delete_pdf(
    request: Request,
    response: Response,
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return delete_pdf_controller(pdf_id, current_user)
