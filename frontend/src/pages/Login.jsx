import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import PasswordEyeIcon from "../components/PasswordEyeIcon.jsx";
import { useAuth } from "../context/AuthContext.jsx";

const Login = () => {
  const { user, isCheckingAuth, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = location.state?.from || "/get-pdf";
  const passwordResetSuccess = Boolean(location.state?.passwordReset);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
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
    if (!cleanEmail || !password) {
      setError("Please enter both your email and password.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      await login(cleanEmail, password);
      navigate(redirectTo, { replace: true });
    } catch (requestError) {
      setError(requestError.message || "Could not sign in.");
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
            <label className="field-group">
              <span>Email</span>
              <input
                type="email"
                autoComplete="email"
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
