import html
import logging

import httpx

from src.config import (
    BREVO_API_KEY,
    BREVO_SENDER_EMAIL,
    BREVO_SENDER_NAME,
    EMAIL_TIMEOUT_SECONDS,
    OTP_EXPIRE_MINUTES,
)

logger = logging.getLogger(__name__)

_BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email"


class EmailServiceError(Exception):
    """Raised when transactional email delivery fails."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def send_password_reset_otp_email(to_email: str, to_name: str, otp_code: str) -> None:
    if not BREVO_API_KEY or not BREVO_SENDER_EMAIL:
        raise RuntimeError(
            "BREVO_API_KEY and BREVO_SENDER_EMAIL must be configured to send OTP emails."
        )

    safe_name = html.escape((to_name or "there").strip())
    safe_otp = html.escape(otp_code)
    subject = f"{otp_code} is your password reset code"

    text_content = (
        f"Hi {to_name or 'there'},\n\n"
        f"Your password reset verification code is: {otp_code}\n\n"
        f"This code expires in {OTP_EXPIRE_MINUTES} minutes. Do not share it with anyone.\n"
        "If you did not request a password reset, you can safely ignore this email.\n\n"
        f"— {BREVO_SENDER_NAME}"
    )

    html_content = f"""\
<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f8fb;font-family:Inter,Segoe UI,Arial,sans-serif;color:#162033;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #dde5ee;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;border-bottom:1px solid #eef2f6;">
          <strong style="font-size:16px;color:#0f766e;">{html.escape(BREVO_SENDER_NAME)}</strong>
        </td>
      </tr>
      <tr>
        <td style="padding:28px;">
          <h1 style="margin:0 0 12px;font-size:20px;color:#162033;">Reset your password</h1>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;">
            Hi {safe_name}, enter this 6-digit verification code to reset your password:
          </p>
          <div style="margin:0 0 20px;padding:16px 20px;background:#f0fdfa;border:1px solid #99d5cb;border-radius:10px;text-align:center;">
            <span style="font-size:32px;font-weight:800;letter-spacing:8px;color:#115e59;font-family:ui-monospace,Consolas,monospace;">{safe_otp}</span>
          </div>
          <p style="margin:0 0 10px;font-size:13px;line-height:1.5;color:#64748b;">
            This code expires in <strong>{OTP_EXPIRE_MINUTES} minutes</strong>. Never share this code with anyone.
          </p>
          <p style="margin:0;font-size:13px;line-height:1.5;color:#64748b;">
            If you did not request a password reset, you can safely ignore this email — your account remains secure.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>"""

    payload = {
        "sender": {"name": BREVO_SENDER_NAME, "email": BREVO_SENDER_EMAIL},
        "to": [{"email": to_email, "name": to_name or to_email}],
        "subject": subject,
        "textContent": text_content,
        "htmlContent": html_content,
    }

    try:
        response = httpx.post(
            _BREVO_SEND_URL,
            headers={
                "api-key": BREVO_API_KEY,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            json=payload,
            timeout=httpx.Timeout(EMAIL_TIMEOUT_SECONDS, connect=8.0),
        )
    except httpx.TimeoutException as exc:
        logger.warning("Brevo email request timed out.")
        raise EmailServiceError(504, "Email service timed out. Please try again.") from exc
    except httpx.HTTPError as exc:
        logger.error("Brevo email transport error: %s", type(exc).__name__)
        raise EmailServiceError(502, "Could not reach email service. Please try again.") from exc

    if response.status_code in {200, 201, 202}:
        return

    summary = ""
    try:
        data = response.json()
        if isinstance(data, dict):
            summary = str(data.get("message") or data.get("code") or "")[:200]
    except Exception:
        summary = (response.text or "")[:200]

    # Never log API key, recipient OTP, or full email body
    logger.error("Brevo email HTTP %s: %s", response.status_code, summary)

    if response.status_code in {401, 403}:
        raise EmailServiceError(
            502,
            "Email service authentication failed. Please check BREVO_API_KEY and verified sender.",
        )
    if response.status_code == 429:
        raise EmailServiceError(
            429,
            "Email rate limit reached. Please try again in a few minutes.",
        )
    raise EmailServiceError(502, "Failed to send verification email. Please try again.")
