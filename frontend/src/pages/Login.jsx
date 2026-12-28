import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import PasswordEyeIcon from "../components/PasswordEyeIcon.jsx";
import TurnstileWidget from "../components/TurnstileWidget.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { getSafeRedirectPath } from "../utils/urlSanitize.js";
import {
  EMAIL_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  validateEmail,
  validatePassword,
} from "../utils/validation.js";

const TURNSTILE_ENABLED = Boolean((import.meta.env.VITE_TURNSTILE_SITE_KEY || "").trim());

const HONEYPOT_CONTAINER_STYLE = {
  position: "absolute",
  left: "-9999px",
  width: "1px",
  height: "1px",
  overflow: "hidden",
};

const Login = () => {
  const { user, isCheckingAuth, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = getSafeRedirectPath(location.state?.from);
  const passwordResetSuccess = Boolean(location.state?.passwordReset);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [website, setWebsite] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  if (!isCheckingAuth && user) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const cleanEmail = email.trim();
    const emailError = validateEmail(cleanEmail);
    if (emailError) {
      setError(emailError);
      return;
    }

    const passwordError = validatePassword(password, 1, PASSWORD_MAX_LENGTH);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (TURNSTILE_ENABLED && !turnstileToken) {
      setError("Please complete the verification check.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      await login(cleanEmail, password, { website, turnstileToken });
      navigate(redirectTo, { replace: true });
    } catch (requestError) {
      setError(requestError.message || "Could not sign in.");
      if (TURNSTILE_ENABLED) {
        setTurnstileResetKey((prev) => prev + 1);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-shell">
      <header className="auth-topbar">
        <Link to="/" className="auth-topbar-brand">
          <span className="brand-mark" aria-hidden="true">AI</span>
          <span>
            <span className="eyebrow">AI PDF Workspace</span>
            <strong>RAG PDF Chat</strong>
          </span>
        </Link>
      </header>

      <div className="auth-center">
        <section className="auth-page">
          <div className="auth-card">
            <h2>Welcome back</h2>
          <p className="lead">
            Sign in with your email and password. Sessions stay signed in securely for 7 days.
          </p>

          {passwordResetSuccess && (
            <p className="auth-notice" role="status">
              Password reset successfully. Sign in with your new password.
            </p>
          )}

          <form className="auth-form" onSubmit={handleSubmit}>
            <div style={HONEYPOT_CONTAINER_STYLE} aria-hidden="true">
              <label htmlFor="login-website">Website</label>
              <input
                id="login-website"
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

            <label className="field-group">
              <span>Password</span>
              <div className="password-input-wrap">
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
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
              <span className="field-link-below">
                <Link to="/forgot-password" className="field-link">
                  Forgot password?
                </Link>
              </span>
            </label>

            <TurnstileWidget onToken={setTurnstileToken} resetKey={turnstileResetKey} />

            {error && (
              <p className="chat-error" role="alert">
                {error}
              </p>
            )}

            <button className="button auth-submit" type="submit" disabled={isSubmitting}>
              {isSubmitting && <span className="button-spinner" aria-hidden="true" />}
              {isSubmitting ? "Signing in..." : "Sign in"}
            </button>
          </form>

          <p className="auth-footer">
            New here? <Link to="/register">Create an account</Link>
          </p>
          </div>
        </section>
      </div>
    </main>
  );
};

export default Login;
