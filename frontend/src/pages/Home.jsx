import { useNavigate } from "react-router-dom";
import DeveloperBadge from "../components/DeveloperBadge.jsx";
import { useAuth } from "../context/AuthContext.jsx";

const Home = () => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  return (
    <main className="app-shell">
      <section className="home-page" aria-label="AI PDF workspace">
        <header className="home-nav home-nav-split">
          <div className="home-nav-brand">
            <div className="brand-mark" aria-hidden="true">AI</div>
            <div>
              <p className="eyebrow">AI PDF Workspace</p>
              <strong>Document assistant</strong>
            </div>
          </div>

          <div className="home-nav-actions">
            <DeveloperBadge />
            {user ? (
              <>
                <span className="nav-user-label" title={user.email}>
                  {user.name || user.email}
                </span>
                <button className="button secondary small-button" type="button" onClick={() => navigate("/chat")}>
                  History
                </button>
                <button className="button ghost-button small-button" type="button" onClick={logout}>
                  Sign out
                </button>
              </>
            ) : (
              <>
                <button className="button ghost-button small-button" type="button" onClick={() => navigate("/login")}>
                  Sign in
                </button>
                <button className="button small-button" type="button" onClick={() => navigate("/register")}>
                  Create account
                </button>
              </>
            )}
          </div>
        </header>

        <div className="home-grid">
          <section className="intro-panel" aria-labelledby="home-title">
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
                onClick={() => navigate(user ? "/get-pdf" : "/register")}
              >
                {user ? "Upload PDF" : "Get Started"}
              </button>
              <button
                className="button secondary"
                onClick={() => navigate(user ? "/chat" : "/login")}
              >
                {user ? "Open History" : "Sign in"}
              </button>
            </div>

            <div className="stats-grid" aria-label="Workspace highlights">
              <div className="stat">
                <strong>01</strong>
                <span>Private PDF uploads</span>
              </div>
              <div className="stat">
                <strong>02</strong>
                <span>Ask with citations</span>
              </div>
              <div className="stat">
                <strong>03</strong>
                <span>7-day secure login</span>
              </div>
            </div>
          </section>

          <aside className="preview-panel" aria-label="Workspace preview">
            <div className="preview-topbar">
              <span>Research-notes.pdf</span>
              <span className="status-pill">Ready</span>
            </div>
            <div className="document-card">
              <div className="doc-line" />
              <div className="doc-line mid" />
              <div className="doc-line short" />
              <div className="answer-strip">
                Summarize the main points and cite the page numbers.
              </div>
              <div className="doc-line mid" />
              <div className="doc-line" />
              <div className="doc-line short" />
            </div>
          </aside>
        </div>
      </section>
    </main>
  );
};

export default Home;
