from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from src.controller.auth_controller import (
    forgot_password_controller,
    login_controller,
    logout_all_controller,
    logout_controller,
    refresh_controller,
    register_controller,
    reset_password_controller,
    update_profile_controller,
    verify_reset_otp_controller,
)
from src.utils.auth_dep import get_current_user
from src.utils.rate_limit import limiter
from src.utils.security import require_csrf_header

auth_router = APIRouter(prefix="/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=1, max_length=128)


class RefreshTokenRequest(BaseModel):
    refresh_token: str | None = Field(default=None, max_length=256)


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class VerifyResetOtpRequest(BaseModel):
    email: EmailStr
    otp: str = Field(..., pattern=r"^\d{6}$")


class ResetPasswordRequest(BaseModel):
    reset_token: str = Field(..., min_length=16, max_length=256)
    new_password: str = Field(..., min_length=8, max_length=128)


class UpdateProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(..., min_length=2, max_length=80)


@auth_router.post("/register", status_code=201)
@limiter.limit("10/hour")
def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return register_controller(request, response, payload.name, str(payload.email), payload.password)


@auth_router.post("/login")
@limiter.limit("15/minute")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return login_controller(request, response, str(payload.email), payload.password)


@auth_router.post("/refresh")
@limiter.limit("30/minute")
def refresh(
    request: Request,
    response: Response,
    payload: RefreshTokenRequest | None = None,
    _: None = Depends(require_csrf_header),
):
    body_token = payload.refresh_token if payload else None
    return refresh_controller(request, response, body_refresh_token=body_token)


@auth_router.post("/logout")
@limiter.limit("30/minute")
def logout(
    request: Request,
    response: Response,
    payload: RefreshTokenRequest | None = None,
    _: None = Depends(require_csrf_header),
):
    body_token = payload.refresh_token if payload else None
    return logout_controller(request, response, body_refresh_token=body_token)


@auth_router.post("/logout-all")
@limiter.limit("10/minute")
def logout_all(
    request: Request,
    response: Response,
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return logout_all_controller(response, current_user)


@auth_router.post("/forgot-password")
@limiter.limit("5/minute;15/hour")
def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return forgot_password_controller(request, str(payload.email))


@auth_router.post("/verify-reset-otp")
@limiter.limit("10/minute;30/hour")
def verify_reset_otp(
    payload: VerifyResetOtpRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return verify_reset_otp_controller(str(payload.email), payload.otp)


@auth_router.post("/reset-password")
@limiter.limit("10/minute;20/hour")
def reset_password(
    payload: ResetPasswordRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return reset_password_controller(response, payload.reset_token, payload.new_password)


@auth_router.get("/me")
@limiter.limit("60/minute")
def me(
    request: Request,
    response: Response,
    current_user: dict = Depends(get_current_user),
):
    return {
        "user": {
            "user_id": current_user["user_id"],
            "email": current_user["email"],
            "name": current_user.get("name", ""),
            "created_at": current_user.get("created_at"),
        }
    }


@auth_router.patch("/me")
@limiter.limit("30/minute")
def update_me(
    payload: UpdateProfileRequest,
    request: Request,
    response: Response,
    current_user: dict = Depends(get_current_user),
    _: None = Depends(require_csrf_header),
):
    return update_profile_controller(current_user, payload.name)
