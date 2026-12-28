import { useEffect, useRef, useState } from "react";
import { sanitizeHttpUrl, sanitizeImageUrl } from "../utils/urlSanitize.js";

const DEVELOPER = {
  name: "Khushal Satani",
  shortName: "Khushal",
  role: "AI & Full-Stack Developer",
  badge: "Creator",
  avatarUrl: "https://github.com/khushal910.png?size=96",
  initials: "KS",
  bio: "Built RAG PDF Chat to make chatting with documents fast, private, and citation-backed — powered by FastAPI, React, MongoDB, and Gemini.",
  githubUrl: "https://github.com/khushal910",
  githubLabel: "github.com/khushal910",
  repoUrl: "https://github.com/khushal910/RAG-PDF-Chat-Boat",
  portfolioUrl: "https://khushalsatani.in",
  portfolioLabel: "khushalsatani.in",
};

const Avatar = ({ size = "md" }) => {
  const [imgFailed, setImgFailed] = useState(false);
  const className = size === "sm" ? "dev-avatar sm" : "dev-avatar md";
  const safeAvatarUrl = sanitizeImageUrl(DEVELOPER.avatarUrl);

  if (imgFailed || !safeAvatarUrl) {
    return (
      <span className={`${className} fallback`} aria-hidden="true">
        {DEVELOPER.initials}
      </span>
    );
  }

  return (
    <img
      src={safeAvatarUrl}
      alt={DEVELOPER.name}
      className={className}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setImgFailed(true)}
    />
  );
};

const DeveloperBadge = () => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef(null);
  const closeTimerRef = useRef(null);

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    clearCloseTimer();
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setIsOpen(false);
    }, 180);
  };

  useEffect(() => {
    return () => clearCloseTimer();
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;

    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div
      className="dev-badge-wrap"
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        className={`dev-trigger-pill ${isOpen ? "open" : ""}`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <Avatar size="sm" />
        <span className="dev-trigger-text">
          <strong>{DEVELOPER.shortName}</strong>
          <span className="dev-trigger-sub">Developer</span>
        </span>
        <svg
          className="dev-trigger-chevron"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {isOpen && (
        <div className="dev-popover" role="dialog" aria-label="Developer details">
          <div className="dev-popover-header">
            <div>
              <strong>Built &amp; Maintained By</strong>
              <span>Independent AI &amp; full-stack project</span>
            </div>
            <a
              href={sanitizeHttpUrl(DEVELOPER.repoUrl) || "#"}
              target="_blank"
              rel="noopener noreferrer"
              className="dev-source-pill"
            >
              Open Source
            </a>
          </div>

          <div className="dev-profile-card">
            <div className="dev-profile-top">
              <Avatar size="md" />
              <div className="dev-profile-identity">
                <div className="dev-name-row">
                  <strong>{DEVELOPER.name}</strong>
                  <span className="dev-role-chip">{DEVELOPER.badge}</span>
                </div>
                <span className="dev-role-subtitle">{DEVELOPER.role}</span>
              </div>
            </div>

            <p className="dev-bio">&ldquo;{DEVELOPER.bio}&rdquo;</p>

            <div className="dev-profile-footer">
              <a
                href={sanitizeHttpUrl(DEVELOPER.githubUrl) || "#"}
                target="_blank"
                rel="noopener noreferrer"
                className="dev-social-link"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                  <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55 0-.27-.01-1.17-.02-2.12-3.2.69-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .96-.31 3.15 1.18a10.9 10.9 0 0 1 5.74 0c2.19-1.49 3.15-1.18 3.15-1.18.62 1.58.23 2.75.11 3.04.73.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.35.78 1.05.78 2.12 0 1.53-.01 2.76-.01 3.14 0 .31.21.67.8.55A11.52 11.52 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
                </svg>
                <span>{DEVELOPER.githubLabel}</span>
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </a>

              <a
                href={sanitizeHttpUrl(DEVELOPER.portfolioUrl) || "#"}
                target="_blank"
                rel="noopener noreferrer"
                className="dev-portfolio-link"
              >
                {DEVELOPER.portfolioLabel}
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DeveloperBadge;
