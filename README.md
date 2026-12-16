# MindMate — Closed-Loop Collaborative Learning Platform

**Core Pitch:** **Weak Spot → SM-2 Flashcards → Socratic Study Circle → Verified Peer Tutor**, tracked on one unified mastery record.

## 1-Click Launch Links
- **Live Interactive Web Demo (GitHub Pages):** https://rajibgain.github.io/MINDMATE/
  *(Runs client-side directly from `docs/index.html` — owner note: ensure repository visibility is Public or Pro and Pages source is set to **GitHub Actions** or **Deploy from `main` → `/docs`** in Repository Settings → Pages).*
- **1-Click Full-Stack Live Server (Render Free Tier — Flask + SQLite + Socket.IO):**
  [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/rajibgain/MINDMATE)

Every AI feature (concept maps, flashcards, Feynman teach-back, Socratic study rooms, practice quizzes, and OCR) works **100% locally via deterministic fallbacks** without API keys, and upgrades seamlessly when `GEMINI_API_KEY` or `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` are set.

## Architecture Highlights
- **Backend**: Flask REST API + Flask-SocketIO (`threading` + `simple-websocket`) + Flask-Limiter + session CSRF protection + strict security headers
- **Database**: SQLite (`schema.sql` + safe auto-migrations + idempotent `seed_demo.py`)
- **Frontend**: Vanilla HTML/CSS/JS SPA + `vis-network` Knowledge Map (with Canvas fallback) + Web Speech API voice explain-back + PWA offline review queue

## Quick Start (Windows / Local)
```powershell
cd d:\major
pip install -r requirements.txt
python seed_demo.py
python app.py
```
Open `http://127.0.0.1:5000` (or `http://127.0.0.1:5000/admin` for Faculty Admin verification).
- **Sample Student**: `aarav.chatterjee@mindmate.edu` / `mindmate123` (or click **AARAV (STUDENT)**)
- **Faculty Admin**: `debashis.roy@mindmate.edu` / `admin12345` (or click **DR. ROY (FACULTY)**)

## Production Run (Gunicorn + SocketIO)
```bash
gunicorn -c gunicorn.conf.py app:app
```
(`worker_class = "gthread"`, `workers = 1`, `threads = 8`, compatible with `Flask-SocketIO` + `simple-websocket` on Python 3.12–3.14).

## Tests
```powershell
python -m pytest -v
```
