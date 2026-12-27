# RAG-PDF-Chat-Boat

Full-stack RAG (Retrieval-Augmented Generation) web app for uploading PDFs and chatting with their contents.

- **Frontend:** React 19 + Vite 8 + React Router 7 (deployed on **Vercel**)
- **Backend:** FastAPI + Uvicorn + LangChain Mistral AI (deployed on **Render**)
- **Database:** MongoDB Atlas (PDF metadata, chunks, `mistral-embed` vectors, and persistent chat history)

---

## Local Development

1. **Configure environment variables:**
   - Copy `backend/.env.example` to `backend/.env` and fill in `MISTRAL_API_KEY` and `MONGODB_URI`.
   - Copy `frontend/.env.example` to `frontend/.env` (`VITE_API_BASE_URL=http://localhost:8000`).

2. **Install dependencies:**
   ```bash
   npm install
   cd frontend && npm install && cd ..
   cd backend && uv sync && cd ..
   ```

3. **Run both servers:**
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Backend: `http://localhost:8000` (health check: `GET /health`)

---

## Production Deployment

### 1. Database — MongoDB Atlas

1. Create a MongoDB Atlas cluster (M0 free tier works) and a database user.
2. In **Network Access**, allow access from Render (or `0.0.0.0/0` if not using static egress IPs).
3. Copy your connection string (`mongodb+srv://...`) for `MONGODB_URI`.
4. *(Recommended)* Create an **Atlas Vector Search Index** on database `rag_pdf_chat`, collection `chunks`, named `pdf_chunks_vector_index`:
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
       }
     ]
   }
   ```
   > If the Atlas Vector Search index is not created yet (or if you use standard MongoDB), the backend automatically falls back to in-app cosine similarity over chunks filtered by `pdf_id`.

---

### 2. Backend — Render

This repo includes [render.yaml](render.yaml) for Blueprint deployment, or configure manually:

- **Root Directory:** `backend`
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `uvicorn main:app --host 0.0.0.0 --port $PORT`
- **Health Check Path:** `/health`

Set these **Environment Variables** in Render:

| Variable | Example / Value |
| --- | --- |
| `PYTHON_VERSION` | `3.11.11` |
| `MISTRAL_API_KEY` | your Mistral API key |
| `MISTRAL_CHAT_MODEL` | `mistral-small-latest` |
| `MISTRAL_EMBED_MODEL` | `mistral-embed` |
| `MONGODB_URI` | `mongodb+srv://...` |
| `MONGODB_DB_NAME` | `rag_pdf_chat` |
| `MONGODB_VECTOR_INDEX` | `pdf_chunks_vector_index` |
| `USE_ATLAS_VECTOR_SEARCH` | `true` |
| `ALLOWED_ORIGINS` | `https://your-app.vercel.app` (comma-separated for multiple) |
| `ALLOWED_ORIGIN_REGEX` | Optional, e.g. `^https://.*\.vercel\.app$` for preview deploys |

---

### 3. Frontend — Vercel

1. Import this repository in Vercel.
2. Set **Root Directory** to `frontend`.
3. Vercel auto-detects Vite (`npm run build`, output `dist`). SPA rewrites are configured in [frontend/vercel.json](frontend/vercel.json).
4. Add the environment variable:
   - `VITE_API_BASE_URL` = `https://your-render-service.onrender.com` (no trailing slash)
5. Deploy, then copy your Vercel production URL into Render's `ALLOWED_ORIGINS` and redeploy/restart the backend if needed.

---

## API Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Health check with MongoDB & Mistral config status |
| `POST` | `/api/upload` | Upload PDF, chunk, embed via Mistral, store in MongoDB |
| `POST` | `/api/chat` | Retrieve relevant chunks, answer with conversation context, save messages |
| `GET` | `/api/pdfs` | List uploaded PDFs sorted by latest activity |
| `GET` | `/api/pdfs/{pdf_id}` | Fetch PDF metadata and persisted chat history |
| `DELETE` | `/api/pdfs/{pdf_id}` | Delete a PDF, its chunks, and its chat history |
