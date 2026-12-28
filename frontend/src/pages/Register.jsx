import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import PasswordEyeIcon from "../components/PasswordEyeIcon.jsx";
import TurnstileWidget from "../components/TurnstileWidget.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import {
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  normalizeName,
  validateEmail,
  validateName,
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

const Register = () => {
  const { user, isCheckingAuth, register } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [website, setWebsite] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  if (!isCheckingAuth && user) {
    return <Navigate to="/get-pdf" replace />;
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const nameError = validateName(name);
    if (nameError) {
      setError(nameError);
      return;
    }

    const cleanName = normalizeName(name);
    const cleanEmail = email.trim();
    const emailError = validateEmail(cleanEmail);
    if (emailError) {
      setError(emailError);
      return;
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (TURNSTILE_ENABLED && !turnstileToken) {
      setError("Please complete the verification check.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      await register(cleanName, cleanEmail, password, { website, turnstileToken });
      navigate("/get-pdf", { replace: true });
    } catch (requestError) {
      setError(requestError.message || "Could not create account.");
      if (TURNSTILE_ENABLED) {
        setTurnstileResetKey((prev) => prev + 1);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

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

          <h2>Create your account</h2>
          <p className="lead">
            Your uploaded PDFs and chats are private to your account. Sessions stay signed in for 7 days.
          </p>

          <form className="auth-form" onSubmit={handleSubmit}>
            <div style={HONEYPOT_CONTAINER_STYLE} aria-hidden="true">
              <label htmlFor="register-website">Website</label>
              <input
                id="register-website"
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
              <span>Full name</span>
              <input
                type="text"
                autoComplete="name"
                maxLength={NAME_MAX_LENGTH}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
                disabled={isSubmitting}
                required
              />
            </label>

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
              <span>Password (min. 8 characters)</span>
              <div className="password-input-wrap">
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a strong password"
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
              <span>Confirm password</span>
              <input
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                maxLength={PASSWORD_MAX_LENGTH}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat your password"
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
              {isSubmitting ? "Creating account..." : "Create account"}
            </button>
          </form>

          <p className="auth-footer">
            Already have an account? <Link to="/login">Sign in</Link>
          </p>
        </div>
      </section>
    </main>
  );
};

export default Register;
