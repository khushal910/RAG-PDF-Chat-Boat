from fastapi import APIRouter, Depends, File, Form, Path, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field

from src.config import MAX_MESSAGE_LENGTH, MAX_PDFS_PER_CHAT
from src.controller.chat_controller import chat_controller
from src.controller.chats_controller import (
    attach_pdfs_controller,
    create_chat_controller,
    delete_chat_controller,
    detach_pdf_controller,
    get_chat_detail_controller,
    list_chats_controller,
    rename_chat_controller,
    upload_multiple_pdfs_new_chat_controller,
    upload_pdfs_to_chat_controller,
)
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


@router.post("/chats/upload", status_code=201)
@limiter.limit("15/hour")
def create_chat_with_uploads(
    request: Request,
    response: Response,
    files: list[UploadFile] = File(...),
    title: str = Form(default=""),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return upload_multiple_pdfs_new_chat_controller(files, current_user, title=title)


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=MAX_MESSAGE_LENGTH)
    chat_id: str | None = Field(default=None, pattern=UUID_PATTERN)
    pdf_id: str | None = Field(default=None, pattern=UUID_PATTERN)


@router.post("/chat")
@limiter.limit("25/minute")
def chat_with_pdf(
    payload: ChatRequest,
    request: Request,
    response: Response,
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    target_chat_id = payload.chat_id or payload.pdf_id or ""
    if not target_chat_id:
        from fastapi import HTTPException, status
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="chat_id or pdf_id is required.",
        )
    return chat_controller(target_chat_id, payload.message, current_user)


# ---------- Multi-PDF Chat Routes ----------

class CreateChatRequest(BaseModel):
    title: str = Field(default="", max_length=160)
    pdf_ids: list[str] = Field(default_factory=list, max_length=MAX_PDFS_PER_CHAT)


class RenameChatRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=160)


class AttachPdfsRequest(BaseModel):
    pdf_ids: list[str] = Field(..., min_length=1, max_length=MAX_PDFS_PER_CHAT)


@router.get("/chats")
@limiter.limit("60/minute")
def list_chats_route(
    request: Request,
    response: Response,
    limit: int = Query(default=50, ge=1, le=100),
    q: str = Query(default="", max_length=120),
    current_user: dict = Depends(get_current_user),
):
    return list_chats_controller(current_user, limit=limit, search=q)


@router.post("/chats", status_code=201)
@limiter.limit("30/minute")
def create_chat_route(
    payload: CreateChatRequest,
    request: Request,
    response: Response,
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return create_chat_controller(current_user, title=payload.title, pdf_ids=payload.pdf_ids)


@router.get("/chats/{chat_id}")
@limiter.limit("60/minute")
def get_chat_detail_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
):
    return get_chat_detail_controller(chat_id, current_user)


@router.patch("/chats/{chat_id}")
@limiter.limit("30/minute")
def rename_chat_route(
    payload: RenameChatRequest,
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return rename_chat_controller(chat_id, payload.title, current_user)


@router.delete("/chats/{chat_id}")
@limiter.limit("30/minute")
def delete_chat_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return delete_chat_controller(chat_id, current_user)


@router.post("/chats/{chat_id}/pdfs")
@limiter.limit("15/hour")
def upload_pdfs_to_chat_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    files: list[UploadFile] = File(...),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return upload_pdfs_to_chat_controller(chat_id, files, current_user)


@router.post("/chats/{chat_id}/pdfs/attach")
@limiter.limit("30/minute")
def attach_pdfs_route(
    payload: AttachPdfsRequest,
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return attach_pdfs_controller(chat_id, payload.pdf_ids, current_user)


@router.delete("/chats/{chat_id}/pdfs/{pdf_id}")
@limiter.limit("30/minute")
def detach_pdf_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return detach_pdf_controller(chat_id, pdf_id, current_user)


# ---------- PDF Library Routes ----------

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
