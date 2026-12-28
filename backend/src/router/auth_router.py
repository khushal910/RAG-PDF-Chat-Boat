from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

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
from src.utils.validation import (
    normalize_and_validate_name,
    validate_email_normalized,
    validate_password_policy,
)

auth_router = APIRouter(prefix="/auth", tags=["auth"])


class _StrictAuthModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class RegisterRequest(_StrictAuthModel):
    name: str = Field(..., min_length=2, max_length=80)
    email: EmailStr = Field(..., max_length=254)
    password: str = Field(..., min_length=8, max_length=128)
    website: str = Field(default="", max_length=200)
    turnstile_token: str = Field(default="", max_length=2048, alias="turnstileToken")

    @field_validator("name", mode="before")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return normalize_and_validate_name(value)

    @field_validator("email", mode="before")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return validate_email_normalized(value)

    @field_validator("password", mode="before")
    @classmethod
    def _validate_password(cls, value: str) -> str:
        return validate_password_policy(value, min_length=8, max_length=128)


class LoginRequest(_StrictAuthModel):
    email: EmailStr = Field(..., max_length=254)
    password: str = Field(..., min_length=1, max_length=128)
    website: str = Field(default="", max_length=200)
    turnstile_token: str = Field(default="", max_length=2048, alias="turnstileToken")

    @field_validator("email", mode="before")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return validate_email_normalized(value)

    @field_validator("password", mode="before")
    @classmethod
    def _validate_password(cls, value: str) -> str:
        return validate_password_policy(value, min_length=1, max_length=128)


class RefreshTokenRequest(_StrictAuthModel):
    refresh_token: str | None = Field(default=None, max_length=256)


class ForgotPasswordRequest(_StrictAuthModel):
    email: EmailStr = Field(..., max_length=254)
    website: str = Field(default="", max_length=200)
    turnstile_token: str = Field(default="", max_length=2048, alias="turnstileToken")

    @field_validator("email", mode="before")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return validate_email_normalized(value)


class VerifyResetOtpRequest(_StrictAuthModel):
    email: EmailStr = Field(..., max_length=254)
    otp: str = Field(..., pattern=r"^\d{6}$")

    @field_validator("email", mode="before")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return validate_email_normalized(value)


class ResetPasswordRequest(_StrictAuthModel):
    reset_token: str = Field(..., min_length=16, max_length=256)
    new_password: str = Field(..., min_length=8, max_length=128)

    @field_validator("new_password", mode="before")
    @classmethod
    def _validate_new_password(cls, value: str) -> str:
        return validate_password_policy(value, min_length=8, max_length=128)


class UpdateProfileRequest(_StrictAuthModel):
    name: str = Field(..., min_length=2, max_length=80)

    @field_validator("name", mode="before")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return normalize_and_validate_name(value)


@auth_router.post("/register", status_code=201)
@limiter.limit("5/hour")
def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return register_controller(
        request,
        response,
        payload.name,
        str(payload.email),
        payload.password,
        website=payload.website,
        turnstile_token=payload.turnstile_token,
    )


@auth_router.post("/login")
@limiter.limit("10/minute")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return login_controller(
        request,
        response,
        str(payload.email),
        payload.password,
        website=payload.website,
        turnstile_token=payload.turnstile_token,
    )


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
@limiter.limit("5/hour")
def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return forgot_password_controller(
        request,
        str(payload.email),
        website=payload.website,
        turnstile_token=payload.turnstile_token,
    )


@auth_router.post("/verify-reset-otp")
@limiter.limit("10/15minutes")
def verify_reset_otp(
    payload: VerifyResetOtpRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_header),
):
    return verify_reset_otp_controller(str(payload.email), payload.otp)


@auth_router.post("/reset-password")
@limiter.limit("5/15minutes")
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
