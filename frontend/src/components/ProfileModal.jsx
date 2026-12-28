import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { NAME_MAX_LENGTH, normalizeName, validateName } from "../utils/validation.js";

const getInitials = (name, email) => {
  const source = (name || email || "U").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
};

const formatMemberSince = (isoString) => {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", year: "numeric" });
};

const ProfileModal = ({ onClose, onSignedOut }) => {
  const { user, updateProfile, logout } = useAuth();
  const initialName = user?.name || "";

  const [name, setName] = useState(initialName);
  const [isSaving, setIsSaving] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const trimmedName = normalizeName(name);
  const hasChanges = trimmedName !== normalizeName(initialName);
  const memberSince = formatMemberSince(user?.created_at);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !isSaving && !isSigningOut && onClose) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isSaving, isSigningOut, onClose]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSaving || isSigningOut) return;

    setError("");
    setSuccess("");

    const nameError = validateName(name);
    if (nameError) {
      setError(nameError);
      return;
    }

    if (!hasChanges) {
      return;
    }

    setIsSaving(true);
    try {
      const updated = await updateProfile(trimmedName);
      setName(updated?.name || trimmedName);
      setSuccess("Profile updated successfully.");
    } catch (err) {
      setError(err?.message || "Could not update your profile.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSignOut = async () => {
    if (isSigningOut || isSaving) return;
    setIsSigningOut(true);
    try {
      await logout();
      if (onClose) onClose();
      if (onSignedOut) onSignedOut();
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
      onClick={() => !isSaving && !isSigningOut && onClose && onClose()}
    >
      <div className="modal-card profile-modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="profile-modal-header">
          <div className="profile-hero-row">
            <span className="profile-avatar-lg" aria-hidden="true">
              {getInitials(trimmedName || user?.name, user?.email)}
            </span>
            <div className="profile-hero-copy">
              <h3 id="profile-modal-title">Profile Settings</h3>
              <span>
                {memberSince ? `Member since ${memberSince}` : "Manage your account details"}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close profile settings"
            disabled={isSaving || isSigningOut}
            onClick={onClose}
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <form className="profile-form" onSubmit={handleSubmit}>
          <label className="field-group">
            <span>Full name</span>
            <input
              type="text"
              value={name}
              minLength={2}
              maxLength={NAME_MAX_LENGTH}
              autoFocus
              disabled={isSaving || isSigningOut}
              placeholder="Your name"
              onChange={(event) => {
                setName(event.target.value);
                if (success) setSuccess("");
                if (error) setError("");
              }}
            />
          </label>

          <div className="field-group">
            <span>Email address</span>
            <div className="profile-readonly-wrap">
              <input
                type="email"
                value={user?.email || ""}
                readOnly
                disabled
                aria-describedby="profile-email-note"
              />
              <svg
                className="profile-lock-icon"
                viewBox="0 0 24 24"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            </div>
            <small id="profile-email-note" className="profile-field-note">
              Your email address cannot be changed.
            </small>
          </div>

          {error && (
            <p className="chat-error" role="alert">
              {error}
            </p>
          )}
          {success && (
            <p className="profile-success" role="status">
              {success}
            </p>
          )}

          <div className="profile-form-actions">
            <button
              type="button"
              className="button secondary small-button"
              onClick={onClose}
              disabled={isSaving || isSigningOut}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="button small-button"
              disabled={isSaving || isSigningOut || !hasChanges}
            >
              {isSaving && <span className="button-spinner" aria-hidden="true" />}
              {isSaving ? "Saving..." : "Save changes"}
            </button>
          </div>
        </form>

        <div className="profile-signout-section">
          <div className="profile-signout-copy">
            <strong>Session</strong>
            <span>Sign out from this browser</span>
          </div>
          <button
            type="button"
            className="signout-button"
            onClick={handleSignOut}
            disabled={isSaving || isSigningOut}
          >
            <svg
              viewBox="0 0 24 24"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            {isSigningOut ? "Signing out..." : "Sign out"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ProfileModal;
