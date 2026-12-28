import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import PasswordEyeIcon from "../components/PasswordEyeIcon.jsx";
import TurnstileWidget from "../components/TurnstileWidget.jsx";
import { API_ENDPOINTS, apiFetch, parseApiError } from "../config/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import {
  EMAIL_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  validateEmail,
  validatePassword,
} from "../utils/validation.js";

const OTP_LENGTH = 6;
const EMPTY_OTP = Array(OTP_LENGTH).fill("");
const TURNSTILE_ENABLED = Boolean((import.meta.env.VITE_TURNSTILE_SITE_KEY || "").trim());

const HONEYPOT_CONTAINER_STYLE = {
  position: "absolute",
  left: "-9999px",
  width: "1px",
  height: "1px",
  overflow: "hidden",
};

const ForgotPassword = () => {
  const navigate = useNavigate();
  const { clearUser } = useAuth();

  const [step, setStep] = useState("email"); // "email" | "otp" | "password" | "done"
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [otpDigits, setOtpDigits] = useState(EMPTY_OTP);
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [expiresMinutes, setExpiresMinutes] = useState(10);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const otpInputRefs = useRef([]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return undefined;
    const timer = window.setTimeout(() => {
      setCooldownSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSeconds]);

  const requestOtp = async (targetEmail, { isResend = false } = {}) => {
    if (!API_ENDPOINTS.auth.forgotPassword) {
      setError("API URL is not configured. Set VITE_API_BASE_URL.");
      return false;
    }

    setError("");
    if (isResend) {
      setIsResending(true);
    } else {
      setIsSubmitting(true);
    }

    try {
      const payload = { email: targetEmail, website };
      if (!isResend && turnstileToken) {
        payload.turnstileToken = turnstileToken;
      }
      const response = await apiFetch(API_ENDPOINTS.auth.forgotPassword, {
        method: "POST",
        skipAuthRefresh: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        setError(parseApiError(data, "Could not send verification code. Please try again."));
        if (TURNSTILE_ENABLED) {
          setTurnstileResetKey((prev) => prev + 1);
        }
        return false;
      }

      setNotice(
        data?.message ||
          "If an account exists for this email, we sent a 6-digit verification code.",
      );
      setExpiresMinutes(Number(data?.expires_in_minutes) || 10);
      setCooldownSeconds(Number(data?.resend_cooldown_seconds) || 60);
      setOtpDigits(EMPTY_OTP);
      setTurnstileToken("");
      setStep("otp");
      window.setTimeout(() => otpInputRefs.current[0]?.focus(), 30);
      return true;
    } catch {
      setError("Could not reach the server. Please try again.");
      if (TURNSTILE_ENABLED) {
        setTurnstileResetKey((prev) => prev + 1);
      }
      return false;
    } finally {
      setIsSubmitting(false);
      setIsResending(false);
    }
  };

  const handleEmailSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    const cleanEmail = email.trim().toLowerCase();
    const emailError = validateEmail(cleanEmail);
    if (emailError) {
      setError(emailError);
      return;
    }
    if (TURNSTILE_ENABLED && !turnstileToken) {
      setError("Please complete the verification check.");
      return;
    }
    setEmail(cleanEmail);
    await requestOtp(cleanEmail, { isResend: false });
  };

  const handleOtpChange = (index, rawValue) => {
    const digitsOnly = rawValue.replace(/\D/g, "");
    if (!digitsOnly) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }

    setError("");
    setOtpDigits((prev) => {
      const next = [...prev];
      const chars = digitsOnly.slice(0, OTP_LENGTH - index).split("");
      chars.forEach((ch, offset) => {
        next[index + offset] = ch;
      });
      return next;
    });

    const nextIndex = Math.min(index + digitsOnly.length, OTP_LENGTH - 1);
    otpInputRefs.current[nextIndex]?.focus();
  };

  const handleOtpKeyDown = (index, event) => {
    if (event.key === "Backspace" && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowLeft" && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < OTP_LENGTH - 1) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (event) => {
    const pasted = (event.clipboardData?.getData("text") || "").replace(/\D/g, "");
    if (!pasted) return;
    event.preventDefault();
    setError("");
    const chars = pasted.slice(0, OTP_LENGTH).split("");
    setOtpDigits(() => {
      const next = [...EMPTY_OTP];
      chars.forEach((ch, idx) => {
        next[idx] = ch;
      });
      return next;
    });
    const focusIdx = Math.min(chars.length, OTP_LENGTH - 1);
    otpInputRefs.current[focusIdx]?.focus();
  };

  const handleVerifyOtp = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const code = otpDigits.join("");
    if (!/^\d{6}$/.test(code)) {
      setError("Please enter the full 6-digit verification code.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      const response = await apiFetch(API_ENDPOINTS.auth.verifyResetOtp, {
        method: "POST",
        skipAuthRefresh: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase(), otp: code }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.reset_token) {
        setError(parseApiError(data, "Invalid or expired verification code."));
        return;
      }

      setResetToken(data.reset_token);
      setNotice("Code verified. Choose a strong new password.");
      setStep("password");
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetPassword = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      setError(passwordError);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      const response = await apiFetch(API_ENDPOINTS.auth.resetPassword, {
        method: "POST",
        skipAuthRefresh: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reset_token: resetToken, new_password: newPassword }),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        setError(parseApiError(data, "Could not reset password. Please try again."));
        return;
      }

      clearUser();
      setStep("done");
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const stepIndex = step === "email" ? 1 : step === "otp" ? 2 : 3;

  return (
    <main className="app-shell">
      <section className="auth-page">
        <div className="auth-card">
          <Link to="/" className="auth-brand">
            <span className="brand-mark" aria-hidden="true">AI</span>
            <span>
              <span className="eyebrow">AI PDF Workspace</span>
              <strong>RAG PDF Chat</strong>
            </span>
          </Link>

          {step !== "done" && (
            <div className="step-indicator" aria-label={`Step ${stepIndex} of 3`}>
              <span className={stepIndex >= 1 ? "active" : ""}>1. Email</span>
              <span className={stepIndex >= 2 ? "active" : ""}>2. Code</span>
              <span className={stepIndex >= 3 ? "active" : ""}>3. Password</span>
            </div>
          )}

          {step === "email" && (
            <>
              <h2>Reset your password</h2>
              <p className="lead">
                Enter your email address and we&apos;ll send a 6-digit verification code.
              </p>

              <form className="auth-form" onSubmit={handleEmailSubmit}>
                <div style={HONEYPOT_CONTAINER_STYLE} aria-hidden="true">
                  <label htmlFor="forgot-website">Website</label>
                  <input
                    id="forgot-website"
                    type="text"
                    name="website"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    tabIndex={-1}
                    autoComplete="off"
                    aria-hidden="true"
                  />
                </div>

                <label className="field-group">
                  <span>Email</span>
                  <input
                    type="email"
                    autoComplete="email"
                    maxLength={EMAIL_MAX_LENGTH}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    disabled={isSubmitting}
                    required
                  />
                </label>

                <TurnstileWidget onToken={setTurnstileToken} resetKey={turnstileResetKey} />

                {error && (
                  <p className="chat-error" role="alert">
                    {error}
                  </p>
                )}

                <button className="button auth-submit" type="submit" disabled={isSubmitting}>
                  {isSubmitting && <span className="button-spinner" aria-hidden="true" />}
                  {isSubmitting ? "Sending code..." : "Send verification code"}
                </button>
              </form>
            </>
          )}

          {step === "otp" && (
            <>
              <h2>Check your email</h2>
              <p className="lead">
                Enter the 6-digit code sent to <strong>{email}</strong>. It expires in{" "}
                {expiresMinutes} minutes.
              </p>

              {notice && <p className="auth-notice">{notice}</p>}

              <form className="auth-form" onSubmit={handleVerifyOtp}>
                <div className="otp-grid" onPaste={handleOtpPaste}>
                  {otpDigits.map((digit, index) => (
                    <input
                      key={index}
                      ref={(el) => {
                        otpInputRefs.current[index] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      autoComplete={index === 0 ? "one-time-code" : "off"}
                      maxLength={OTP_LENGTH}
                      className="otp-digit"
                      value={digit}
                      onChange={(e) => handleOtpChange(index, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(index, e)}
                      disabled={isSubmitting}
                      aria-label={`Digit ${index + 1}`}
                    />
                  ))}
                </div>

                {error && (
                  <p className="chat-error" role="alert">
                    {error}
                  </p>
                )}

                <button className="button auth-submit" type="submit" disabled={isSubmitting}>
                  {isSubmitting && <span className="button-spinner" aria-hidden="true" />}
                  {isSubmitting ? "Verifying..." : "Verify code"}
                </button>
              </form>

              <div className="auth-secondary-actions">
                <button
                  type="button"
                  className="account-link-button"
                  onClick={() => requestOtp(email, { isResend: true })}
                  disabled={cooldownSeconds > 0 || isResending || isSubmitting}
                >
                  {isResending
                    ? "Sending..."
                    : cooldownSeconds > 0
                      ? `Resend code in ${cooldownSeconds}s`
                      : "Resend code"}
                </button>
                <button
                  type="button"
                  className="account-link-button"
                  onClick={() => {
                    setStep("email");
                    setError("");
                    setNotice("");
                    setOtpDigits(EMPTY_OTP);
                    setTurnstileToken("");
                  }}
                >
                  Change email
                </button>
              </div>
            </>
          )}

          {step === "password" && (
            <>
              <h2>Create a new password</h2>
              <p className="lead">
                For security, updating your password will sign out all other active sessions.
              </p>

              {notice && <p className="auth-notice">{notice}</p>}

              <form className="auth-form" onSubmit={handleResetPassword}>
                <label className="field-group">
                  <span>New password (min. 8 characters)</span>
                  <div className="password-input-wrap">
                    <input
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      maxLength={PASSWORD_MAX_LENGTH}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Enter a strong password"
                      disabled={isSubmitting}
                      required
                    />
                    <button
                      type="button"
                      className="password-toggle"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      title={showPassword ? "Hide password" : "Show password"}
                    >
                      <PasswordEyeIcon visible={showPassword} />
                    </button>
                  </div>
                </label>

                <label className="field-group">
                  <span>Confirm new password</span>
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    maxLength={PASSWORD_MAX_LENGTH}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat your new password"
                    disabled={isSubmitting}
                    required
                  />
                </label>

                {error && (
                  <p className="chat-error" role="alert">
                    {error}
                  </p>
                )}

                <button className="button auth-submit" type="submit" disabled={isSubmitting}>
                  {isSubmitting && <span className="button-spinner" aria-hidden="true" />}
                  {isSubmitting ? "Updating password..." : "Reset password"}
                </button>
              </form>
            </>
          )}

          {step === "done" && (
            <>
              <div className="auth-success" role="status">
                <strong>Password updated!</strong>
                <p>
                  Your password has been reset and all previous sessions have been signed out.
                </p>
              </div>
              <button
                type="button"
                className="button auth-submit"
                onClick={() =>
                  navigate("/login", { replace: true, state: { passwordReset: true } })
                }
              >
                Back to Sign in
              </button>
            </>
          )}

          {step !== "done" && (
            <p className="auth-footer">
              Remembered your password? <Link to="/login">Sign in</Link>
            </p>
          )}
        </div>
      </section>
    </main>
  );
};

export default ForgotPassword;
