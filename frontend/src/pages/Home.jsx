import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import DeveloperBadge from "../components/DeveloperBadge.jsx";
import ProfileModal from "../components/ProfileModal.jsx";
import { useAuth } from "../context/AuthContext.jsx";

const DEMO_QA = [
  {
    id: "summary",
    question: "Summarize the key points",
    pages: [1, 2],
    answer:
      "This research report outlines three core goals: reducing query latency below 300ms, adding strict per-user document isolation, and citing exact source page numbers for every answer.",
  },
  {
    id: "limits",
    question: "What are the upload limits?",
    pages: [3],
    answer:
      "Each PDF can be up to 15 MB and 150 pages. Files are validated by magic bytes, deduplicated via SHA-256 hash, and indexed into 900-character overlapping chunks.",
  },
  {
    id: "security",
    question: "How is my data protected?",
    pages: [4, 5],
    answer:
      "Passwords are hashed with Argon2id, sessions stay signed in for 7 days with rotating tokens, and retrieved PDF text is wrapped inside untrusted context tags to block prompt injection.",
  },
];

const PIPELINE_STEPS = [
  {
    number: "01",
    title: "Upload & Validate",
    badge: "Streaming read",
    summary:
      "PDFs are streamed in 1 MB chunks, checked for valid %PDF- magic bytes, and deduplicated by SHA-256 hash so you never re-index the same file twice.",
    points: [
      "Rejects corrupt, empty, or password-protected PDFs",
      "Enforces 15 MB / 150-page safe limits",
      "Saves document metadata scoped strictly to your account",
    ],
    previewTitle: "POST /api/upload",
    previewLines: [
      { label: "Header check", value: "%PDF-1.7 valid", tone: "ok" },
      { label: "SHA-256 hash", value: "Unique document", tone: "ok" },
      { label: "Pages extracted", value: "12 readable pages", tone: "info" },
    ],
  },
  {
    number: "02",
    title: "Chunk & Embed",
    badge: "1024-dim vectors",
    summary:
      "Each page is cleaned and split into 900-character overlapping chunks with page numbers attached, then embedded into L2-normalized vectors via Gemini.",
    points: [
      "Preserves page numbers for exact citations",
      "150-char overlap prevents cutting answers in half",
      "Stored safely in MongoDB with automatic rollback on failure",
    ],
    previewTitle: "gemini-embedding-001",
    previewLines: [
      { label: "Task type", value: "RETRIEVAL_DOCUMENT", tone: "info" },
      { label: "Vector size", value: "1024 dimensions", tone: "ok" },
      { label: "Storage", value: "MongoDB chunks", tone: "ok" },
    ],
  },
  {
    number: "03",
    title: "Vector Retrieval",
    badge: "Relevance gated",
    summary:
      "Your question is embedded with the same model and matched against your PDF's chunks using MongoDB Atlas Vector Search (with pure-Python cosine fallback).",
    points: [
      "Strictly filtered by both user_id and pdf_id",
      "Returns the top 5 highest-scoring chunks",
      "Filters out low-relevance noise before answering",
    ],
    previewTitle: "$vectorSearch · Top 5",
    previewLines: [
      { label: "Page 2 · chunk 4", value: "score 0.89", tone: "ok" },
      { label: "Page 5 · chunk 11", value: "score 0.81", tone: "ok" },
      { label: "Page 8 · chunk 19", value: "score 0.74", tone: "info" },
    ],
  },
  {
    number: "04",
    title: "Grounded Answer",
    badge: "Prompt-safe",
    summary:
      "Retrieved chunks and recent chat turns are sent to Gemini with strict grounding rules inside <pdf_context> tags, returning rich Markdown and page chips.",
    points: [
      "Refuses to hallucinate when context is missing",
      "Remembers follow-up questions in the conversation",
      "Persists messages to History with instant preload",
    ],
    previewTitle: "gemini-2.5-flash",
    previewLines: [
      { label: "Formatting", value: "Rich Markdown", tone: "ok" },
      { label: "Citations", value: "p. 2 · p. 5 · p. 8", tone: "ok" },
      { label: "History sync", value: "Saved to MongoDB", tone: "info" },
    ],
  },
];

const FEATURES = [
  {
    title: "Exact Page Citations",
    description:
      "Every grounded answer links back to the exact source pages (p. 2, p. 5) so you can verify facts in seconds.",
    icon: (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <polyline points="9 15 11 17 15 13" />
      </svg>
    ),
  },
  {
    title: "Instant Preloaded History",
    description:
      "Conversations are grouped by date, searchable, renameable, cached in your tab, and preloaded on hover for zero-lag switching.",
    icon: (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <polyline points="12 7 12 12 15 14" />
      </svg>
    ),
  },
  {
    title: "Private Per-User Isolation",
    description:
      "Every document, embedding chunk, vector query, and chat message is strictly scoped to your authenticated account.",
    icon: (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="11" width="18" height="10" rx="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
      </svg>
    ),
  },
  {
    title: "Follow-up Memory",
    description:
      "Ask natural follow-ups like “explain that point in simpler terms” — recent turns travel safely with each query.",
    icon: (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    title: "7-Day Secure Sessions & OTP",
    description:
      "Argon2id password hashing, rotating refresh tokens, logout-all control, and Brevo email OTP password reset with rate limits.",
    icon: (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
        <polyline points="9 12 11 14 15 10" />
      </svg>
    ),
  },
  {
    title: "Beautiful Markdown Answers",
    description:
      "Headings, nested lists, tables, and code blocks render cleanly with one-click copy — never raw asterisks or broken text.",
    icon: (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
    ),
  },
];

const FAQS = [
  {
    q: "Are my uploaded PDFs and chats private?",
    a: "Yes. Every database query and vector search filters by your user_id, so no other user can view, search, rename, or delete your documents or chat history.",
  },
  {
    q: "What file types and sizes are supported?",
    a: "Standard text-based PDFs up to 15 MB and 150 pages. Corrupted, password-protected, or image-only scanned PDFs are rejected with a clear message before indexing.",
  },
  {
    q: "How do I know the AI isn't making things up?",
    a: "Retrieved chunks are filtered by similarity score and framed as untrusted data. If the answer isn't clearly supported by your PDF, the assistant replies that it couldn't find it instead of guessing.",
  },
  {
    q: "Do I stay logged in when I close my browser tab?",
    a: "Yes. Sessions stay active for 7 days using rotating refresh tokens stored as SHA-256 hashes in MongoDB, and you can revoke every active session anytime with Sign out all.",
  },
  {
    q: "What if I forget my password?",
    a: "Click Forgot password? on the Sign in page. You'll receive a 6-digit OTP via Brevo (securely hashed, short-lived, and rate-limited) to set a new password securely.",
  },
];

const Home = () => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [selectedDemoId, setSelectedDemoId] = useState(DEMO_QA[0].id);
  const [isDemoThinking, setIsDemoThinking] = useState(false);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [openFaqIndex, setOpenFaqIndex] = useState(0);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const demoTimerRef = useRef(null);

  const handleSignOut = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await logout();
    } finally {
      setIsSigningOut(false);
    }
  };

  const selectedDemo = DEMO_QA.find((item) => item.id === selectedDemoId) || DEMO_QA[0];
  const activeStep = PIPELINE_STEPS[activeStepIndex] || PIPELINE_STEPS[0];

  useEffect(() => {
    return () => {
      if (demoTimerRef.current) {
        window.clearTimeout(demoTimerRef.current);
      }
    };
  }, []);

  const handleSelectDemo = (demoId) => {
    if (demoId === selectedDemoId && !isDemoThinking) return;
    if (demoTimerRef.current) {
      window.clearTimeout(demoTimerRef.current);
    }
    setSelectedDemoId(demoId);
    setIsDemoThinking(true);
    demoTimerRef.current = window.setTimeout(() => {
      setIsDemoThinking(false);
    }, 340);
  };

  return (
    <div className="landing-shell">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <div className="home-nav-brand">
            <div className="brand-mark" aria-hidden="true">AI</div>
            <div>
              <p className="eyebrow">AI PDF Workspace</p>
              <strong>RAG PDF Chat</strong>
            </div>
          </div>

          <nav className="landing-links" aria-label="Page sections">
            <a href="#how-it-works">How it works</a>
            <a href="#features">Features</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="home-nav-actions">
            <DeveloperBadge />
            {user ? (
              <>
                <button
                  className="button secondary small-button"
                  type="button"
                  onClick={() => navigate("/chat")}
                >
                  History
                </button>
                <button
                  className="button ghost-button small-button"
                  type="button"
                  onClick={() => setIsProfileOpen(true)}
                >
                  Profile
                </button>
                <button
                  className="signout-button"
                  type="button"
                  onClick={handleSignOut}
                  disabled={isSigningOut}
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
              </>
            ) : (
              <>
                <button
                  className="button ghost-button small-button"
                  type="button"
                  onClick={() => navigate("/login")}
                >
                  Sign in
                </button>
                <button
                  className="button small-button"
                  type="button"
                  onClick={() => navigate("/register")}
                >
                  Create account
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="landing-main">
        {/* Hero Section */}
        <section className="landing-hero" aria-labelledby="home-title">
          <div className="home-grid">
            <section className="intro-panel">
              <div className="intro-copy">
                <p className="eyebrow">Read faster</p>
                <h1 id="home-title">Chat with your PDF in a focused workspace.</h1>
                <p className="lead">
                  Upload a document, ask direct questions with page citations, and keep every
                  conversation private to your account.
                </p>
              </div>

              <div className="action-row">
                <button
                  className="button"
                  type="button"
                  onClick={() => navigate(user ? "/get-pdf" : "/register")}
                >
                  {user ? "Upload PDF" : "Get Started Free"}
                </button>
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => navigate(user ? "/chat" : "/login")}
                >
                  {user ? "Open History" : "Sign in"}
                </button>
              </div>

              <div className="stats-grid" aria-label="Workspace highlights">
                <div className="stat">
                  <strong>15 MB</strong>
                  <span>Fast PDF uploads</span>
                </div>
                <div className="stat">
                  <strong>p. N</strong>
                  <span>Source page citations</span>
                </div>
                <div className="stat">
                  <strong>7 days</strong>
                  <span>Secure session login</span>
                </div>
              </div>
            </section>

            <aside className="preview-panel" aria-label="Interactive chat preview">
              <div className="preview-topbar">
                <span>Research-notes.pdf</span>
                <span className="status-pill">{isDemoThinking ? "Thinking..." : "Interactive demo"}</span>
              </div>

              <div className="demo-card">
                <div className="demo-prompt-row" role="tablist" aria-label="Try a sample question">
                  {DEMO_QA.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={selectedDemoId === item.id}
                      className={`demo-prompt-pill ${selectedDemoId === item.id ? "active" : ""}`}
                      onClick={() => handleSelectDemo(item.id)}
                    >
                      {item.question}
                    </button>
                  ))}
                </div>

                <div className="demo-thread">
                  <div className="demo-bubble user">{selectedDemo.question}</div>
                  <div className="demo-bubble assistant">
                    {isDemoThinking ? (
                      <span className="demo-thinking">
                        <span className="typing-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        Searching PDF chunks...
                      </span>
                    ) : (
                      <>
                        <p>{selectedDemo.answer}</p>
                        <div className="source-chips">
                          {selectedDemo.pages.map((p) => (
                            <span className="source-chip" key={p}>
                              p. {p}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </section>

        {/* How It Works Section */}
        <section id="how-it-works" className="landing-section" aria-labelledby="how-title">
          <div className="section-heading">
            <p className="eyebrow">How It Works</p>
            <h2 id="how-title">From raw PDF to cited answers in four steps.</h2>
            <p className="lead">
              Click each step to explore how the backend processes, stores, retrieves, and
              safely answers questions about your documents.
            </p>
          </div>

          <div className="pipeline-interactive">
            <div className="pipeline-steps" role="tablist" aria-label="RAG pipeline steps">
              {PIPELINE_STEPS.map((step, index) => (
                <button
                  key={step.number}
                  type="button"
                  role="tab"
                  aria-selected={activeStepIndex === index}
                  className={`pipeline-step-tab ${activeStepIndex === index ? "active" : ""}`}
                  onClick={() => setActiveStepIndex(index)}
                >
                  <span className="pipeline-step-num">{step.number}</span>
                  <span className="pipeline-step-label">
                    <strong>{step.title}</strong>
                    <small>{step.badge}</small>
                  </span>
                </button>
              ))}
            </div>

            <div className="pipeline-detail-card" role="tabpanel">
              <div className="pipeline-detail-copy">
                <span className="pipeline-badge">Step {activeStep.number} · {activeStep.badge}</span>
                <h3>{activeStep.title}</h3>
                <p>{activeStep.summary}</p>
                <ul className="pipeline-points">
                  {activeStep.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              </div>

              <div className="pipeline-console" aria-hidden="true">
                <div className="pipeline-console-bar">
                  <span className="console-dot" />
                  <span className="console-dot" />
                  <span className="console-dot" />
                  <strong>{activeStep.previewTitle}</strong>
                </div>
                <div className="pipeline-console-body">
                  {activeStep.previewLines.map((line) => (
                    <div className="console-row" key={line.label}>
                      <span>{line.label}</span>
                      <code className={`console-val ${line.tone}`}>{line.value}</code>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Features Section */}
        <section id="features" className="landing-section" aria-labelledby="features-title">
          <div className="section-heading">
            <p className="eyebrow">Features</p>
            <h2 id="features-title">Built for speed, privacy, and clear answers.</h2>
            <p className="lead">
              Every piece of the workspace is engineered to feel fast, stay private, and keep
              every conversation grounded in your actual PDF.
            </p>
          </div>

          <div className="features-grid">
            {FEATURES.map((feature) => (
              <article className="feature-card" key={feature.title}>
                <div className="feature-icon" aria-hidden="true">
                  {feature.icon}
                </div>
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
              </article>
            ))}
          </div>
        </section>

        {/* FAQ Section */}
        <section id="faq" className="landing-section" aria-labelledby="faq-title">
          <div className="section-heading">
            <p className="eyebrow">FAQ</p>
            <h2 id="faq-title">Common questions</h2>
          </div>

          <div className="faq-list">
            {FAQS.map((item, index) => {
              const isOpen = openFaqIndex === index;
              return (
                <div className={`faq-item ${isOpen ? "open" : ""}`} key={item.q}>
                  <button
                    type="button"
                    className="faq-question"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaqIndex((prev) => (prev === index ? -1 : index))}
                  >
                    <span>{item.q}</span>
                    <svg
                      className="faq-chevron"
                      viewBox="0 0 24 24"
                      width="18"
                      height="18"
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
                  {isOpen && <p className="faq-answer">{item.a}</p>}
                </div>
              );
            })}
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="landing-cta" aria-label="Get started">
          <div>
            <p className="eyebrow light">Start reading smarter</p>
            <h2>Ready to chat with your first PDF?</h2>
            <p>Create a free account, upload a document, and get cited answers in seconds.</p>
          </div>
          <div className="cta-actions">
            <button
              className="button cta-primary"
              type="button"
              onClick={() => navigate(user ? "/get-pdf" : "/register")}
            >
              {user ? "Upload a PDF" : "Create Free Account"}
            </button>
            <button
              className="button cta-secondary"
              type="button"
              onClick={() => navigate(user ? "/chat" : "/login")}
            >
              {user ? "Open History" : "Sign in"}
            </button>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-footer-inner">
          <div className="home-nav-brand">
            <div className="brand-mark small" aria-hidden="true">AI</div>
            <span className="footer-copy">
              <strong>RAG PDF Chat</strong> · Built by Khushal Satani
            </span>
          </div>

          <div className="footer-links">
            <a href="#how-it-works">How it works</a>
            <a href="#features">Features</a>
            <a href="#faq">FAQ</a>
            <a
              href="https://github.com/khushal910/RAG-PDF-Chat-Boat"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
            <a href="https://khushalsatani.in" target="_blank" rel="noopener noreferrer">
              Portfolio
            </a>
          </div>
        </div>
      </footer>

      {isProfileOpen && (
        <ProfileModal
          onClose={() => setIsProfileOpen(false)}
          onSignedOut={() => navigate("/login", { replace: true })}
        />
      )}
    </div>
  );
};

export default Home;
