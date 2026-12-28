from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, ConfigDict, Field, field_validator

from src.config import MAX_MESSAGE_LENGTH, MAX_PDFS_PER_CHAT, MAX_REQUEST_FORM_TITLE_LENGTH
from src.controller.chat_controller import chat_controller
from src.controller.chats_controller import (
    attach_existing_pdfs_controller,
    create_chat_controller,
    delete_chat_controller,
    delete_pdf_from_chat_controller,
    get_chat_detail_controller,
    get_pdf_file_controller,
    list_available_pdfs_controller,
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
from src.utils.validation import UUID_PATTERN, strip_control_chars, validate_safe_filename

router = APIRouter()


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _clean_title(value: str, *, allow_empty: bool = True) -> str:
    if not isinstance(value, str):
        raise ValueError("Title must be a valid string.")
    if "\x00" in value:
        raise ValueError("Title contains invalid characters.")
    cleaned = " ".join(strip_control_chars(value, keep_newlines=False).split()).strip()
    if not allow_empty and not cleaned:
        raise ValueError("Title cannot be empty.")
    return cleaned[:MAX_REQUEST_FORM_TITLE_LENGTH]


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
    title: str = Form(default="", max_length=MAX_REQUEST_FORM_TITLE_LENGTH),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    try:
        clean_title = _clean_title(title, allow_empty=True)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    return upload_multiple_pdfs_new_chat_controller(files, current_user, title=clean_title)


class ChatRequest(_StrictModel):
    message: str = Field(..., min_length=1, max_length=MAX_MESSAGE_LENGTH)
    chat_id: str | None = Field(default=None, pattern=UUID_PATTERN)
    pdf_id: str | None = Field(default=None, pattern=UUID_PATTERN)

    @field_validator("message", mode="before")
    @classmethod
    def _validate_message(cls, value: str) -> str:
        if not isinstance(value, str):
            raise ValueError("Message must be a valid string.")
        if "\x00" in value:
            raise ValueError("Message contains invalid characters.")
        cleaned = strip_control_chars(value, keep_newlines=True).strip()
        if not cleaned:
            raise ValueError("Message cannot be empty.")
        return cleaned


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
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="chat_id or pdf_id is required.",
        )
    return chat_controller(target_chat_id, payload.message, current_user)


# ---------- Strictly Isolated Per-Chat Multi-PDF Routes ----------

class CreateChatRequest(_StrictModel):
    title: str = Field(default="", max_length=MAX_REQUEST_FORM_TITLE_LENGTH)

    @field_validator("title", mode="before")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        return _clean_title(value, allow_empty=True)


class RenameChatRequest(_StrictModel):
    title: str = Field(..., min_length=1, max_length=MAX_REQUEST_FORM_TITLE_LENGTH)

    @field_validator("title", mode="before")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        return _clean_title(value, allow_empty=False)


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
    return create_chat_controller(current_user, title=payload.title)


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
@limiter.limit("40/hour")
def upload_pdfs_to_chat_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    files: list[UploadFile] = File(...),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return upload_pdfs_to_chat_controller(chat_id, files, current_user)


class AttachPdfsRequest(_StrictModel):
    pdf_ids: list[Annotated[str, Field(pattern=UUID_PATTERN)]] = Field(
        ...,
        min_length=1,
        max_length=MAX_PDFS_PER_CHAT,
    )


@router.get("/chats/{chat_id}/available-pdfs")
@limiter.limit("60/minute")
def list_available_pdfs_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    q: str = Query(default="", max_length=120),
    limit: int = Query(default=50, ge=1, le=100),
    current_user: dict = Depends(get_current_user),
):
    return list_available_pdfs_controller(chat_id, current_user, search=q, limit=limit)


@router.post("/chats/{chat_id}/pdfs/attach")
@limiter.limit("30/minute")
def attach_existing_pdfs_route(
    payload: AttachPdfsRequest,
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return attach_existing_pdfs_controller(chat_id, payload.pdf_ids, current_user)


@router.get("/chats/{chat_id}/pdfs/{pdf_id}/file")
@limiter.limit("60/minute")
def get_pdf_file_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
):
    return get_pdf_file_controller(chat_id, pdf_id, current_user)


@router.delete("/chats/{chat_id}/pdfs/{pdf_id}")
@limiter.limit("30/minute")
def delete_pdf_from_chat_route(
    request: Request,
    response: Response,
    chat_id: str = Path(..., pattern=UUID_PATTERN),
    pdf_id: str = Path(..., pattern=UUID_PATTERN),
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return delete_pdf_from_chat_controller(chat_id, pdf_id, current_user)


# ---------- Per-Chat PDF Endpoints (cross-chat listing blocked) ----------

class RenamePdfRequest(_StrictModel):
    filename: str = Field(..., min_length=1, max_length=160)

    @field_validator("filename", mode="before")
    @classmethod
    def _validate_filename(cls, value: str) -> str:
        return validate_safe_filename(value)


@router.get("/pdfs")
@limiter.limit("60/minute")
def list_pdfs(
    request: Request,
    response: Response,
    chat_id: str = Query(..., pattern=UUID_PATTERN),
    limit: int = Query(default=50, ge=1, le=100),
    q: str = Query(default="", max_length=120),
    current_user: dict = Depends(get_current_user),
):
    return list_pdfs_controller(current_user, limit=limit, search=q, chat_id=chat_id)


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
