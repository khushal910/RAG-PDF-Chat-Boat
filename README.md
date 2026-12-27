# RAG-PDF-Chat-Boat

Production-hardened full-stack RAG (Retrieval-Augmented Generation) web app for uploading PDFs and chatting with their contents with private per-user accounts.

- **Frontend:** React 19 + Vite 8 + React Router 7 (**Vercel**)
- **Backend:** FastAPI + Uvicorn + LangChain Mistral AI (**Render**)
- **Database:** MongoDB Atlas (users, 7-day hashed sessions, PDF metadata, `mistral-embed` chunks, chat history)
- **Auth:** Custom email/password registration & login with **Argon2id** hashing, short-lived **JWT access tokens (15 min)**, rotating **7-day refresh sessions** stored hashed in MongoDB, **HttpOnly/Secure/SameSite cookies**, and CSRF header protection.

---

## Local Development

1. **Configure environment variables:**
   - Copy `backend/.env.example` to `backend/.env` and set `MISTRAL_API_KEY`, `MONGODB_URI`, and a random `JWT_SECRET_KEY` (32+ chars).
   - Copy `frontend/.env.example` to `frontend/.env` (`VITE_API_BASE_URL=http://localhost:8000`).

2. **Install dependencies:**
   ```bash
   npm install
   cd frontend && npm ci && cd ..
   cd backend && uv sync && cd ..
   ```

3. **Run both servers:**
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Backend: `http://localhost:8000` (docs enabled in dev at `/docs`)

---

## Production Deployment

### 1. Database — MongoDB Atlas

1. Create an Atlas cluster (M0 free tier works) and a **least-privilege** DB user (`readWrite` on `rag_pdf_chat` only).
2. Copy your connection string (`mongodb+srv://...`) for `MONGODB_URI`.
3. Create an **Atlas Vector Search Index** on database `rag_pdf_chat`, collection `chunks`, named `pdf_chunks_vector_index`:
   ```json
   {
     "fields": [
       {
         "type": "vector",
         "path": "embedding",
         "numDimensions": 1024,
         "similarity": "cosine"
       },
       {
         "type": "filter",
         "path": "pdf_id"
       },
       {
         "type": "filter",
         "path": "user_id"
       }
     ]
   }
   ```
   > If the Atlas index is not created yet, the backend falls back to capped cosine similarity scoped by both `pdf_id` and `user_id`.

---

### 2. Backend — Render

Uses [render.yaml](render.yaml) (Blueprint) or configure manually:

- **Root Directory:** `backend`
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `uvicorn main:app --host 0.0.0.0 --port $PORT`
- **Health Check Path:** `/health/live` (readiness check: `/health/ready`)

Important production environment variables:

| Variable | Value |
| --- | --- |
| `ENVIRONMENT` | `production` (disables `/docs`, enforces secure cookies) |
| `JWT_SECRET_KEY` | Random 32+ char secret (`generateValue: true` in `render.yaml`) |
| `COOKIE_SECURE` | `true` |
| `COOKIE_SAMESITE` | `none` (required for cross-site Vercel → Render cookies) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `15` |
| `SESSION_EXPIRE_DAYS` | `7` |
| `MISTRAL_API_KEY` | Your rotated Mistral API key |
| `MONGODB_URI` | Your Atlas `mongodb+srv://...` URI |
| `ALLOWED_ORIGINS` | Exact Vercel URL, e.g. `https://your-app.vercel.app` |
| `ALLOWED_ORIGIN_REGEX` | Optional narrow preview URL pattern for **your** Vercel project only |

---

### 3. Frontend — Vercel

1. Import this repo in Vercel with **Root Directory** = `frontend`.
2. Add env var `VITE_API_BASE_URL` = `https://your-render-service.onrender.com` (no trailing slash).
3. Security headers and SPA rewrites are configured in [frontend/vercel.json](frontend/vercel.json).
4. Set Render's `ALLOWED_ORIGINS` to your deployed Vercel production URL.

---

## API Endpoints

### Auth
| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/auth/register` | Create account (Argon2id hash), start 7-day session, set HttpOnly cookies |
| `POST` | `/api/auth/login` | Verify credentials, start 7-day session, set HttpOnly cookies |
| `POST` | `/api/auth/refresh` | Rotate refresh token cookie & issue fresh 15-min access token cookie |
| `POST` | `/api/auth/logout` | Revoke current session & clear cookies |
| `POST` | `/api/auth/logout-all` | Revoke all active sessions for the current user |
| `GET` | `/api/auth/me` | Return current authenticated user |

### Documents & Chat (Authenticated, User-Scoped)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health/live` | Instant liveness probe |
| `GET` | `/health/ready` | Readiness probe (pings MongoDB, checks vector index & config) |
| `POST` | `/api/upload` | Streaming PDF validation, SHA-256 dedup, per-page chunking, Mistral embeddings |
| `POST` | `/api/chat` | User-scoped RAG retrieval, structured prompt framing, page citations, atomic history save |
| `GET` | `/api/pdfs` | List current user's uploaded PDFs |
| `GET` | `/api/pdfs/{pdf_id}` | Fetch PDF metadata and persisted chat history |
| `DELETE` | `/api/pdfs/{pdf_id}` | Delete PDF, chunks, and messages (child-first safe delete) |
