import { useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import PasswordEyeIcon from "../components/PasswordEyeIcon.jsx";
import { useAuth } from "../context/AuthContext.jsx";

const Register = () => {
  const { user, isCheckingAuth, register } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  if (!isCheckingAuth && user) {
    return <Navigate to="/get-pdf" replace />;
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const cleanName = name.trim();
    const cleanEmail = email.trim();

    if (cleanName.length < 2) {
      setError("Name must be at least 2 characters.");
      return;
    }
    if (!cleanEmail) {
      setError("Please enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setError("");
    setIsSubmitting(true);
    try {
      await register(cleanName, cleanEmail, password);
      navigate("/get-pdf", { replace: true });
    } catch (requestError) {
      setError(requestError.message || "Could not create account.");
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
            <label className="field-group">
              <span>Full name</span>
              <input
                type="text"
                autoComplete="name"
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
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat your password"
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
