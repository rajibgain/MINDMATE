"""MindMate Flask + SocketIO REST API & SQLite backend."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import random
import re
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path
from typing import Any

from flask import Flask, abort, g, jsonify, request, send_from_directory, session
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from flask_socketio import SocketIO, emit, join_room as sio_join, leave_room as sio_leave
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

from seed_demo import seed_database
from study_engine import (
    apply_sm2,
    evaluate_explain,
    extract_text_from_upload,
    generate_practice_questions_from_notes,
    generate_study_artifacts,
    summarize_chat_messages,
)

BASE_DIR = Path(__file__).resolve().parent
socketio = SocketIO(cors_allowed_origins="*", async_mode="threading")

# In-memory active room presence {room_id: {sid: user_name}}
_ROOM_PRESENCE: dict[int, dict[str, str]] = {}


def _safe_json_loads(raw: str) -> Any:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE | re.DOTALL).strip()
    return json.loads(text)


def gemini_call(contents: Any, as_json: bool = False) -> str | None:
    """Call Google Gemini API safely with default model fallback."""
    if not os.environ.get("GEMINI_API_KEY"):
        return None
    try:
        from google import genai  # type: ignore

        model = os.environ.get("GEMINI_MODEL") or "gemini-2.5-flash"
        cfg = {"response_mime_type": "application/json"} if as_json else None
        return genai.Client().models.generate_content(
            model=model,
            contents=contents,
            config=cfg,
        ).text
    except Exception:
        return None


def _ensure_migrations(conn: sqlite3.Connection) -> None:
    """Safely add any missing columns to existing SQLite tables."""
    migrations = {
        "users": [
            ("is_admin", "INTEGER NOT NULL DEFAULT 0"),
            ("language", "TEXT NOT NULL DEFAULT 'English'"),
        ],
        "study_sets": [
            ("subject", "TEXT NOT NULL DEFAULT 'General'"),
            ("language", "TEXT NOT NULL DEFAULT 'English'"),
        ],
        "flashcards": [
            ("concept_id", "INTEGER"),
            ("due_on", "TEXT NOT NULL DEFAULT '2026-01-01'"),
            ("last_reviewed_on", "TEXT DEFAULT NULL"),
        ],
        "rooms": [
            ("mode", "TEXT NOT NULL DEFAULT 'normal'"),
            ("pomodoro_started_at", "TEXT DEFAULT NULL"),
            ("pomodoro_duration_sec", "INTEGER NOT NULL DEFAULT 1500"),
        ],
        "messages": [
            ("hidden_answer", "TEXT NOT NULL DEFAULT ''"),
        ],
        "questions": [
            ("difficulty", "INTEGER NOT NULL DEFAULT 2"),
            ("concept", "TEXT NOT NULL DEFAULT 'General'"),
            ("concept_id", "INTEGER"),
        ],
        "attempts": [
            ("session_id", "INTEGER"),
            ("tab_switches", "INTEGER NOT NULL DEFAULT 0"),
            ("counts_for_leaderboard", "INTEGER NOT NULL DEFAULT 1"),
        ],
        "bookings": [
            ("slot_id", "INTEGER"),
            ("meet_link", "TEXT NOT NULL DEFAULT ''"),
        ],
        "tutor_profiles": [
            ("verified_at", "TEXT DEFAULT NULL"),
        ],
    }
    for table, cols in migrations.items():
        existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        for col, col_def in cols:
            if col not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")
    conn.commit()


def create_app(db_path: str | None = None, testing: bool = False, ratelimit_enabled: bool | None = None) -> Flask:
    app = Flask(__name__, static_folder=str(BASE_DIR / "static"), static_url_path="")
    if ratelimit_enabled is None:
        ratelimit_enabled = os.environ.get("RATELIMIT_ENABLED", "true").lower() != "false"

    app.config.update(
        SECRET_KEY=os.environ.get("SECRET_KEY") or "mindmate-dev-secret-change-in-prod",
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_HTTPONLY=True,
        MAX_CONTENT_LENGTH=6 * 1024 * 1024,
        DB_PATH=db_path or os.environ.get("DB_PATH", str(BASE_DIR / "mindmate.db")),
        TESTING=testing,
        RATELIMIT_ENABLED=ratelimit_enabled,
    )

    limiter = Limiter(
        key_func=get_remote_address,
        app=app,
        storage_uri="memory://",
        enabled=ratelimit_enabled,
    )
    app._limiter = limiter
    socketio.init_app(app)

    def db() -> sqlite3.Connection:
        if "db" not in g:
            conn = sqlite3.connect(app.config["DB_PATH"])
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            g.db = conn
        return g.db

    @app.teardown_appcontext
    def close_db(_exc: BaseException | None) -> None:
        conn = g.pop("db", None)
        if conn is not None:
            conn.close()

    def run_sql(sql: str, *args: Any) -> sqlite3.Cursor:
        cur = db().execute(sql, args)
        db().commit()
        return cur

    def query_rows(sql: str, *args: Any) -> list[dict[str, Any]]:
        return [dict(r) for r in db().execute(sql, args).fetchall()]

    def init_db() -> None:
        schema_sql = (BASE_DIR / "schema.sql").read_text(encoding="utf-8")
        with app.app_context():
            conn = db()
            conn.executescript(schema_sql)
            _ensure_migrations(conn)
            seed_database(conn)

    def _get_csrf_token() -> str:
        tok = session.get("csrf_token")
        if not tok:
            tok = secrets.token_urlsafe(24)
            session["csrf_token"] = tok
        return tok

    # ---------- Security Headers & CSRF ----------
    @app.before_request
    def enforce_csrf():
        if request.path.startswith("/api/") and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            sent = request.headers.get("X-CSRF-Token", "")
            expected = session.get("csrf_token", "")
            if not expected or not sent or not hmac.compare_digest(sent, expected):
                abort(403, description="Missing or invalid CSRF token.")
            if (
                request.method in {"POST", "PUT", "PATCH"}
                and request.data
                and not request.is_json
                and not (request.mimetype or "").startswith("multipart/form-data")
            ):
                abort(415, description="Content-Type must be application/json.")

    @app.after_request
    def apply_security_headers(resp):
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        resp.headers["Permissions-Policy"] = "geolocation=()"
        resp.headers["Content-Security-Policy"] = (
            "default-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com "
            "https://unpkg.com https://cdn.jsdelivr.net https://checkout.razorpay.com; "
            "script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net https://checkout.razorpay.com; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; "
            "connect-src 'self' ws: wss: http: https:; "
            "img-src 'self' data: blob: https:; "
            "frame-src https://checkout.razorpay.com https://meet.jit.si;"
        )
        return resp

    @app.errorhandler(HTTPException)
    def handle_http_error(err: HTTPException):
        if request.path.startswith("/api/"):
            return jsonify({"error": err.description or err.name, "code": err.code}), err.code
        return err

    @app.errorhandler(429)
    def handle_rate_limit(err):
        return jsonify({"error": "Rate limit exceeded. Please slow down briefly.", "code": 429}), 429

    def _safe_int(val: Any, field: str = "id") -> int:
        try:
            return int(val)
        except (TypeError, ValueError):
            abort(400, description=f"Invalid integer for field: {field}")

    def json_body(*required_keys: str) -> dict[str, Any]:
        data = request.get_json(silent=True) or {}
        if not isinstance(data, dict):
            abort(400, description="Invalid JSON payload.")
        for key in required_keys:
            val = data.get(key)
            if val is None or (isinstance(val, str) and not val.strip()) or (isinstance(val, (list, dict)) and len(val) == 0):
                abort(400, description=f"Missing or empty field: {key}")
        return data

    def login_required(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            if "uid" not in session:
                abort(401, description="Authentication required.")
            if not query_rows("SELECT 1 FROM users WHERE id = ?", session["uid"]):
                session.clear()
                abort(401, description="Session expired.")
            return fn(*args, **kwargs)
        return wrapper

    def admin_required(fn):
        @wraps(fn)
        @login_required
        def wrapper(*args, **kwargs):
            u = query_rows("SELECT is_admin FROM users WHERE id = ?", session["uid"])
            if not u or not u[0]["is_admin"]:
                abort(403, description="Admin privilege required.")
            return fn(*args, **kwargs)
        return wrapper

    # ---------- XP, Streak, Mastery & Achievement Engines ----------
    def _award_xp(uid: int, source: str, ref_key: str, amount: int, daily_cap: int | None = None) -> int:
        if amount <= 0:
            return 0
        today = datetime.now(timezone.utc).date().isoformat()
        if daily_cap is not None:
            used = query_rows(
                "SELECT COALESCE(SUM(amount), 0) AS s FROM xp_ledger WHERE user_id = ? AND source = ? AND created_on = ?",
                uid, source, today,
            )[0]["s"]
            remaining = max(0, daily_cap - used)
            amount = min(amount, remaining)
            if amount <= 0:
                return 0
        try:
            run_sql(
                "INSERT INTO xp_ledger(user_id, source, ref_key, amount, created_on) VALUES(?,?,?,?,?)",
                uid, source, ref_key, amount, today,
            )
        except sqlite3.IntegrityError:
            return 0
        run_sql("UPDATE users SET total_xp = total_xp + ? WHERE id = ?", amount, uid)
        return amount

    def _compute_streak(uid: int) -> int:
        rows = query_rows(
            "SELECT DISTINCT d FROM ("
            "  SELECT taken_on AS d FROM attempts WHERE user_id = ? "
            "  UNION SELECT last_reviewed_on AS d FROM flashcards f JOIN study_sets s ON s.id = f.set_id WHERE s.user_id = ? AND f.last_reviewed_on IS NOT NULL "
            "  UNION SELECT DATE(sent_at) AS d FROM messages WHERE user_id = ? "
            "  UNION SELECT logged_on AS d FROM focus_logs WHERE user_id = ?"
            ") WHERE d IS NOT NULL ORDER BY d DESC",
            uid, uid, uid, uid,
        )
        active = {r["d"] for r in rows if r["d"]}
        if not active:
            return 0
        today = datetime.now(timezone.utc).date()
        cursor = today if today.isoformat() in active else (today - timedelta(days=1))
        if cursor.isoformat() not in active:
            return 0
        streak = 0
        while cursor.isoformat() in active:
            streak += 1
            cursor -= timedelta(days=1)
        return streak

    def _recompute_concept_mastery(uid: int, concept_name: str, concept_id: int | None = None) -> float:
        cards = query_rows(
            "SELECT f.mastered, f.interval_days FROM flashcards f JOIN study_sets s ON s.id = f.set_id "
            "WHERE s.user_id = ? AND (f.concept_id = ? OR LOWER(f.concept) = LOWER(?))",
            uid, concept_id or -1, concept_name,
        )
        if not cards and concept_name:
            like_pat = f"%{concept_name.lower()}%"
            cards = query_rows(
                "SELECT f.mastered, f.interval_days FROM flashcards f JOIN study_sets s ON s.id = f.set_id "
                "WHERE s.user_id = ? AND (LOWER(f.question) LIKE ? OR LOWER(f.answer) LIKE ?)",
                uid, like_pat, like_pat,
            )
        card_score = None
        if cards:
            vals = [100.0 if c["mastered"] or (c["interval_days"] or 0) >= 21 else min(85.0, (c["interval_days"] or 0) * 4.0) for c in cards]
            card_score = sum(vals) / len(vals)

        exam_rows = query_rows(
            "SELECT is_correct FROM attempt_concept_stats WHERE user_id = ? AND LOWER(concept) = LOWER(?)",
            uid, concept_name,
        )
        exam_score = (sum(r["is_correct"] for r in exam_rows) / len(exam_rows) * 100.0) if exam_rows else None

        feyn_rows = query_rows(
            "SELECT clarity_score FROM feynman_logs WHERE user_id = ? AND (concept_id = ? OR LOWER(concept) = LOWER(?)) "
            "ORDER BY id DESC LIMIT 1",
            uid, concept_id or -1, concept_name,
        )
        feyn_score = float(feyn_rows[0]["clarity_score"]) if feyn_rows else None

        parts = [p for p in (card_score, exam_score, feyn_score) if p is not None]
        blended = round(sum(parts) / len(parts), 1) if parts else 0.0

        if concept_id:
            run_sql("UPDATE concepts SET mastery_score = ? WHERE id = ?", blended, concept_id)
        else:
            run_sql(
                "UPDATE concepts SET mastery_score = ? WHERE LOWER(name) = LOWER(?) "
                "AND set_id IN (SELECT id FROM study_sets WHERE user_id = ?)",
                blended, concept_name, uid,
            )
        return blended

    def _leaderboard_rows(period: str = "all") -> list[dict[str, Any]]:
        date_clause = "AND a.taken_on >= DATE('now', '-6 days')" if period == "weekly" else ""
        rows = query_rows(
            f"SELECT u.id, u.name, u.role_title, u.helpful_count, u.focus_minutes, "
            f"COALESCE((SELECT SUM(a.score) FROM attempts a WHERE a.user_id = u.id AND a.counts_for_leaderboard = 1 {date_clause}), 0) AS exam_points, "
            f"COALESCE((SELECT SUM(a.total) FROM attempts a WHERE a.user_id = u.id AND a.counts_for_leaderboard = 1 {date_clause}), 0) AS exam_total "
            f"FROM users u ORDER BY exam_points DESC, u.helpful_count DESC, u.id ASC"
        )
        for idx, r in enumerate(rows, start=1):
            r["rank"] = idx
            r["accuracy"] = round((r["exam_points"] / r["exam_total"]) * 100) if r["exam_total"] else 0
        return rows

    def _evaluate_achievements(uid: int) -> list[dict[str, Any]]:
        user = query_rows("SELECT helpful_count, focus_minutes FROM users WHERE id = ?", uid)[0]
        total_cards = query_rows(
            "SELECT COUNT(*) AS c FROM flashcards f JOIN study_sets s ON s.id = f.set_id WHERE s.user_id = ?",
            uid,
        )[0]["c"]
        feynman_cnt = query_rows("SELECT COUNT(*) AS c FROM feynman_logs WHERE user_id = ?", uid)[0]["c"]
        streak = _compute_streak(uid)
        lb = _leaderboard_rows("all")
        rank_row = next((r for r in lb if r["id"] == uid), None)
        is_top10 = bool(rank_row and rank_row["exam_points"] > 0 and rank_row["rank"] <= 10)

        rules = {
            "first_100_cards": total_cards >= 100,
            "streak_7": streak >= 7,
            "top_10": is_top10,
            "helpful_teammate": (user["helpful_count"] or 0) >= 5,
            "feynman_speaker": feynman_cnt >= 1,
            "deep_focus": (user["focus_minutes"] or 0) >= 60,
        }
        catalog = query_rows("SELECT id, code, title, description, rule_hint FROM achievements ORDER BY id")
        for ach in catalog:
            if rules.get(ach["code"]):
                run_sql(
                    "INSERT OR IGNORE INTO user_achievements(user_id, achievement_id) VALUES(?,?)",
                    uid, ach["id"],
                )
        unlocked_map = {
            r["achievement_id"]: r["unlocked_at"]
            for r in query_rows("SELECT achievement_id, unlocked_at FROM user_achievements WHERE user_id = ?", uid)
        }
        return [
            {
                "code": ach["code"],
                "title": ach["title"],
                "description": ach["description"],
                "rule_hint": ach["rule_hint"],
                "unlocked": ach["id"] in unlocked_map,
                "unlocked_at": unlocked_map.get(ach["id"]),
            }
            for ach in catalog
        ]

    def _notify(uid: int, kind: str, title: str, body: str = "", link_page: str = "home") -> None:
        if not uid:
            return
        run_sql(
            "INSERT INTO notifications(user_id, kind, title, body, link_page) VALUES(?,?,?,?,?)",
            uid, kind, title[:100], body[:240], link_page,
        )

    def _weak_spots_for_user(uid: int, limit: int = 3) -> list[dict[str, Any]]:
        concepts = query_rows(
            "SELECT c.id AS concept_id, c.set_id, c.name, c.summary, c.mastery_score, s.subject, s.title AS set_title "
            "FROM concepts c JOIN study_sets s ON s.id = c.set_id "
            "WHERE s.user_id = ? ORDER BY c.mastery_score ASC, c.id ASC LIMIT ?",
            uid, limit,
        )
        rooms = query_rows("SELECT id, name, topic FROM rooms ORDER BY id")
        tutors = query_rows(
            "SELECT t.user_id AS id, u.name, t.subjects, t.price "
            "FROM tutor_profiles t JOIN users u ON u.id = t.user_id WHERE t.verified = 1"
        )
        user_msgs = query_rows(
            "SELECT r.topic, m.room_id FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.user_id = ?",
            uid,
        )
        for c in concepts:
            subj_low = (c["subject"] or "").lower()
            name_low = (c["name"] or "").lower()
            room = next((r for r in rooms if subj_low in (r["topic"] or "").lower() or name_low in (r["name"] or "").lower()), rooms[0] if rooms else None)
            tutor = next((t for t in tutors if subj_low in t["subjects"].lower() or name_low in t["subjects"].lower()), tutors[0] if tutors else None)
            c["recommended_room"] = room
            c["recommended_tutor"] = tutor

            cards_done = bool(query_rows(
                "SELECT 1 FROM flashcards f JOIN study_sets s ON s.id = f.set_id "
                "WHERE s.user_id = ? AND (f.concept_id = ? OR LOWER(f.concept) = LOWER(?)) AND f.last_rating IS NOT NULL LIMIT 1",
                uid, c["concept_id"], c["name"],
            ))
            explained_done = bool(query_rows(
                "SELECT 1 FROM feynman_logs WHERE user_id = ? AND (concept_id = ? OR LOWER(concept) = LOWER(?)) "
                "AND clarity_score >= 70 LIMIT 1",
                uid, c["concept_id"], c["name"],
            ))
            circle_done = any(subj_low in (m["topic"] or "").lower() for m in user_msgs) or (room and any(m["room_id"] == room["id"] for m in user_msgs))
            retested_done = bool(query_rows(
                "SELECT 1 FROM attempt_concept_stats WHERE user_id = ? AND LOWER(concept) = LOWER(?) AND is_correct = 1 LIMIT 1",
                uid, c["name"],
            )) and (c["mastery_score"] or 0) >= 75
            c["loop_steps"] = {
                "cards_done": cards_done,
                "explained_done": explained_done,
                "circle_done": bool(circle_done),
                "retested_done": retested_done,
            }
        return concepts

    def _serialize_set(row: dict[str, Any]) -> dict[str, Any]:
        today = datetime.now(timezone.utc).date().isoformat()
        cards = query_rows(
            "SELECT id, set_id, concept_id, concept, question, answer, card_type, mastered, ease, interval_days, reps, last_rating, due_on, due_at "
            "FROM flashcards WHERE set_id = ? ORDER BY id",
            row["id"],
        )
        concepts = query_rows(
            "SELECT id, set_id, name, summary, mastery_score FROM concepts WHERE set_id = ? ORDER BY id",
            row["id"],
        )
        edges = query_rows(
            "SELECT id, source_concept_id, target_concept_id, relation FROM concept_edges WHERE set_id = ?",
            row["id"],
        )
        summary = json.loads(row.get("summary_json") or "{}")
        due_count = sum(1 for c in cards if (c.get("due_on") or today) <= today)
        return {
            "id": row["id"],
            "title": row["title"],
            "subject": row["subject"],
            "language": row["language"],
            "source_notes": row["source_notes"],
            "summary": summary,
            "concepts": concepts,
            "edges": edges,
            "cards": cards,
            "mastered_count": sum(1 for c in cards if c["mastered"]),
            "due_count": due_count,
            "created_at": row["created_at"],
        }

    # ---------- Static SPA Routes ----------
    @app.get("/")
    @app.get("/admin")
    def home():
        return send_from_directory(app.static_folder, "index.html")

    @app.get("/api/csrf")
    def get_csrf():
        return {"csrf_token": _get_csrf_token()}

    @app.get("/api/health")
    def health():
        authed = False
        if "uid" in session:
            authed = bool(query_rows("SELECT 1 FROM users WHERE id = ?", session["uid"]))
        return {
            "status": "ok",
            "authenticated": authed,
            "csrf_token": _get_csrf_token(),
            "ai_configured": bool(os.environ.get("GEMINI_API_KEY")),
            "payments_configured": bool(os.environ.get("RAZORPAY_KEY_ID") and os.environ.get("RAZORPAY_KEY_SECRET")),
        }

    # ---------- Auth ----------
    @app.post("/api/register")
    @limiter.limit("10 per minute")
    def register():
        d = json_body("name", "email", "password")
        password = str(d["password"])
        if len(password) < 8:
            abort(400, description="Password must be at least 8 characters.")
        email = str(d["email"]).strip().lower()
        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
            abort(400, description="Please enter a valid email address.")
        name = str(d["name"]).strip()[:60]
        if len(name) < 2:
            abort(400, description="Name must be at least 2 characters.")
        role_title = str(d.get("role_title") or "Curious Learner").strip()[:48] or "Curious Learner"
        language = str(d.get("language") or "English").strip()
        if language not in {"English", "Hindi", "Bengali"}:
            language = "English"
        try:
            uid = run_sql(
                "INSERT INTO users(name, email, password_hash, role_title, language) VALUES(?,?,?,?,?)",
                name, email, generate_password_hash(password), role_title, language,
            ).lastrowid
        except sqlite3.IntegrityError:
            abort(409, description="An account with this email already exists.")
        session["uid"] = uid
        # Auto-enroll newly registered learner into starter public study circles
        for r in query_rows("SELECT id FROM rooms ORDER BY id ASC LIMIT 5"):
            run_sql("INSERT OR IGNORE INTO room_members(room_id, user_id) VALUES(?,?)", r["id"], uid)
        _notify(uid, "welcome", "Welcome to MindMate!", "Start with a Starter Deck or 5-Q Diagnostic to find your weak spots.", "home")
        return {"id": uid, "name": name, "email": email, "role_title": role_title, "language": language, "csrf_token": _get_csrf_token()}, 201

    @app.post("/api/auth/forgot")
    @limiter.limit("8 per minute")
    def forgot_password():
        d = json_body("email")
        email = str(d["email"]).strip().lower()
        users = query_rows("SELECT id FROM users WHERE email = ?", email)
        if not users:
            return {"sent": True, "message": "If an account exists for that email, a reset code was issued."}
        uid = users[0]["id"]
        code = secrets.token_hex(3).upper()
        token_hash = hashlib.sha256(code.encode()).hexdigest()
        expires_at = (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat()
        run_sql("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0", uid)
        run_sql("INSERT INTO password_resets(user_id, token_hash, expires_at) VALUES(?,?,?)", uid, token_hash, expires_at)
        payload: dict[str, Any] = {"sent": True, "message": "Reset code generated (valid 15 min)."}
        if os.environ.get("ENV", "").lower() != "production" and not os.environ.get("SMTP_HOST"):
            payload["dev_reset_code"] = code
        return payload

    @app.post("/api/auth/reset")
    @limiter.limit("10 per minute")
    def reset_password():
        d = json_body("email", "code", "new_password")
        email = str(d["email"]).strip().lower()
        code = str(d["code"]).strip().upper()
        new_pw = str(d["new_password"])
        if len(new_pw) < 8:
            abort(400, description="New password must be at least 8 characters.")
        users = query_rows("SELECT id FROM users WHERE email = ?", email)
        if not users:
            abort(400, description="Invalid reset code or email.")
        uid = users[0]["id"]
        resets = query_rows("SELECT * FROM password_resets WHERE user_id = ? AND used = 0 ORDER BY id DESC LIMIT 1", uid)
        if not resets:
            abort(400, description="No active reset request found.")
        row = resets[0]
        if datetime.now(timezone.utc) > datetime.fromisoformat(row["expires_at"]):
            abort(400, description="Reset code expired. Request a new one.")
        sent_hash = hashlib.sha256(code.encode()).hexdigest()
        if not hmac.compare_digest(sent_hash, row["token_hash"]):
            abort(400, description="Incorrect reset code.")
        run_sql("UPDATE users SET password_hash = ? WHERE id = ?", generate_password_hash(new_pw), uid)
        run_sql("UPDATE password_resets SET used = 1 WHERE id = ?", row["id"])
        return {"ok": True}

    @app.post("/api/login")
    @limiter.limit("20 per minute")
    def login():
        d = json_body("email", "password")
        email = str(d["email"]).strip().lower()
        rows = query_rows("SELECT * FROM users WHERE email = ?", email)
        if not rows or not check_password_hash(rows[0]["password_hash"], str(d["password"])):
            abort(401, description="Invalid email or password.")
        session["uid"] = rows[0]["id"]
        return {"id": rows[0]["id"], "name": rows[0]["name"], "is_admin": bool(rows[0]["is_admin"]), "csrf_token": _get_csrf_token()}

    @app.post("/api/auth/password")
    @login_required
    def change_password():
        d = json_body("current_password", "new_password")
        new_pw = str(d["new_password"])
        if len(new_pw) < 8:
            abort(400, description="New password must be at least 8 characters.")
        row = query_rows("SELECT password_hash FROM users WHERE id = ?", session["uid"])[0]
        if not check_password_hash(row["password_hash"], str(d["current_password"])):
            abort(401, description="Current password is incorrect.")
        run_sql("UPDATE users SET password_hash = ? WHERE id = ?", generate_password_hash(new_pw), session["uid"])
        return {"ok": True}

    @app.post("/api/demo-login")
    @limiter.limit("20 per minute")
    def demo_login():
        role = str((request.get_json(silent=True) or {}).get("role") or "student")
        if role == "admin":
            rows = query_rows("SELECT id, name, is_admin FROM users WHERE email = 'debashis.roy@mindmate.edu' OR is_admin = 1 ORDER BY id LIMIT 1")
        else:
            rows = query_rows("SELECT id, name, is_admin FROM users WHERE email = 'aarav.chatterjee@mindmate.edu' OR is_admin = 0 ORDER BY id LIMIT 1")
        if not rows:
            abort(404, description="Sample account not seeded.")
        session["uid"] = rows[0]["id"]
        return {"id": rows[0]["id"], "name": rows[0]["name"], "is_admin": bool(rows[0]["is_admin"])}

    @app.post("/api/logout")
    def logout():
        session.clear()
        return {"ok": True, "csrf_token": _get_csrf_token()}

    @app.get("/api/me")
    @login_required
    def me():
        user = query_rows(
            "SELECT id, name, email, role_title, is_admin, language, calm_mode, total_xp, helpful_count, focus_minutes "
            "FROM users WHERE id = ?",
            session["uid"],
        )[0]
        user["streak_days"] = _compute_streak(session["uid"])
        user["csrf_token"] = _get_csrf_token()
        return user

    @app.patch("/api/preferences")
    @login_required
    def update_preferences():
        d = request.get_json(silent=True) or {}
        if "name" in d and len(str(d["name"]).strip()) >= 2:
            run_sql("UPDATE users SET name = ? WHERE id = ?", str(d["name"]).strip()[:60], session["uid"])
        if "calm_mode" in d:
            run_sql("UPDATE users SET calm_mode = ? WHERE id = ?", 1 if d["calm_mode"] else 0, session["uid"])
        if "language" in d and d["language"] in {"English", "Hindi", "Bengali"}:
            run_sql("UPDATE users SET language = ? WHERE id = ?", d["language"], session["uid"])
        if "role_title" in d and str(d["role_title"]).strip():
            run_sql("UPDATE users SET role_title = ? WHERE id = ?", str(d["role_title"]).strip()[:48], session["uid"])
        return me()

    # ---------- Prompt 1: Real Stats & Leaderboard ----------
    @app.get("/api/stats")
    @login_required
    def stats():
        uid = session["uid"]
        today = datetime.now(timezone.utc).date().isoformat()
        user = me()
        streak = user["streak_days"]
        lb = _leaderboard_rows("all")
        rank_row = next((r for r in lb if r["id"] == uid), None)
        global_rank = rank_row["rank"] if rank_row else len(lb)

        cards = query_rows(
            "SELECT f.id, f.mastered, f.due_on, f.interval_days, s.subject, s.title, s.id AS set_id "
            "FROM flashcards f JOIN study_sets s ON s.id = f.set_id WHERE s.user_id = ?",
            uid,
        )
        flashcards_total = len(cards)
        flashcards_due = sum(1 for c in cards if (c["due_on"] or today) <= today)
        flashcards_mastered = sum(1 for c in cards if c["mastered"] or (c["interval_days"] or 0) >= 21)

        # Subject mastery blending cards + attempts
        attempts = query_rows(
            "SELECT id, subject, mode, score, total, duration_sec, tab_switches, taken_on FROM attempts WHERE user_id = ? ORDER BY id DESC",
            uid,
        )
        subj_stats: dict[str, dict[str, int]] = {}
        for c in cards:
            st = subj_stats.setdefault(c["subject"] or "General", {"m": 0, "tc": 0, "es": 0, "et": 0})
            st["tc"] += 1
            if c["mastered"] or (c["interval_days"] or 0) >= 21:
                st["m"] += 1
        for a in attempts:
            if a["subject"] == "Mixed":
                continue
            st = subj_stats.setdefault(a["subject"] or "General", {"m": 0, "tc": 0, "es": 0, "et": 0})
            st["es"] += a["score"]
            st["et"] += a["total"]

        subject_mastery = []
        for subj, st in subj_stats.items():
            cp = (st["m"] / st["tc"] * 100) if st["tc"] else None
            ep = (st["es"] / st["et"] * 100) if st["et"] else None
            pct = round(0.5 * cp + 0.5 * ep) if (cp is not None and ep is not None) else round(cp if cp is not None else (ep or 0))
            subject_mastery.append({"subject": subj, "percent": pct, "cards_mastered": st["m"], "cards_total": st["tc"]})

        # Upcoming revision by set
        sets = query_rows("SELECT id, title, subject FROM study_sets WHERE user_id = ? ORDER BY id DESC", uid)
        upcoming_revision = []
        for s in sets:
            set_cards = [c for c in cards if c["set_id"] == s["id"]]
            due_now = sum(1 for c in set_cards if (c["due_on"] or today) <= today)
            upcoming_revision.append({
                "set_id": s["id"],
                "title": s["title"],
                "subject": s["subject"],
                "due_count": due_now,
                "total_cards": len(set_cards),
            })

        total_score = sum(a["score"] for a in attempts)
        total_qs = sum(a["total"] for a in attempts)
        accuracy = round((total_score / total_qs) * 100) if total_qs else 0

        flashcard_xp_today = query_rows(
            "SELECT COALESCE(SUM(amount), 0) AS s FROM xp_ledger WHERE user_id = ? AND source = 'flashcard' AND created_on = ?",
            uid, today,
        )[0]["s"]

        weak_spots = _weak_spots_for_user(uid, limit=3)
        if flashcards_due > 0:
            daily_mission = {
                "title": f"Clear {min(5, flashcards_due)} due spaced-repetition cards",
                "action": "study",
                "reward": "+20 XP upon card mastery",
                "done": False,
            }
        elif weak_spots:
            daily_mission = {
                "title": f"Strengthen weak concept: {weak_spots[0]['name']}",
                "action": "explain",
                "reward": "Raises concept mastery",
                "done": False,
            }
        else:
            daily_mission = {
                "title": "All caught up — take an adaptive diagnostic check!",
                "action": "arena",
                "reward": "Keeps rhythm alive",
                "done": True,
            }

        # 12-week heatmap
        start_day = datetime.now(timezone.utc).date() - timedelta(days=83)
        focus_days = query_rows(
            "SELECT logged_on AS d, SUM(minutes) AS mins FROM focus_logs WHERE user_id = ? AND logged_on >= ? GROUP BY logged_on",
            uid, start_day.isoformat(),
        )
        att_days = query_rows(
            "SELECT taken_on AS d, COUNT(*) AS cnt FROM attempts WHERE user_id = ? AND taken_on >= ? GROUP BY taken_on",
            uid, start_day.isoformat(),
        )
        act_map: dict[str, int] = {}
        for r in focus_days:
            act_map[r["d"]] = act_map.get(r["d"], 0) + (r["mins"] or 0)
        for r in att_days:
            act_map[r["d"]] = act_map.get(r["d"], 0) + (r["cnt"] or 0) * 15
        heatmap = [
            {
                "date": (start_day + timedelta(days=i)).isoformat(),
                "minutes": act_map.get((start_day + timedelta(days=i)).isoformat(), 0),
                "intensity": min(4, (act_map.get((start_day + timedelta(days=i)).isoformat(), 0) + 14) // 15)
                if act_map.get((start_day + timedelta(days=i)).isoformat(), 0) > 0 else 0,
            }
            for i in range(84)
        ]

        feynman_count = query_rows("SELECT COUNT(*) AS c FROM feynman_logs WHERE user_id = ?", uid)[0]["c"]
        conquered_spots = query_rows(
            "SELECT c.id AS concept_id, c.name, c.mastery_score, s.subject "
            "FROM concepts c JOIN study_sets s ON s.id = c.set_id "
            "WHERE s.user_id = ? AND c.mastery_score >= 75 "
            "AND EXISTS(SELECT 1 FROM flashcards f WHERE (f.concept_id = c.id OR LOWER(f.concept) = LOWER(c.name)) AND f.last_rating IS NOT NULL) "
            "ORDER BY c.mastery_score DESC LIMIT 6",
            uid,
        )
        unread_notifications = query_rows(
            "SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0",
            uid,
        )[0]["c"]
        return {
            "user": user,
            "streak": streak,
            "global_rank": global_rank,
            "exam_points": rank_row["exam_points"] if rank_row else 0,
            "flashcards_total": flashcards_total,
            "flashcards_due": flashcards_due,
            "flashcards_mastered": flashcards_mastered,
            "flashcard_xp_today": flashcard_xp_today,
            "flashcard_xp_cap": 100,
            "accuracy": accuracy,
            "sessions_completed": len(attempts),
            "feynman_count": feynman_count,
            "subject_mastery": subject_mastery,
            "achievements": _evaluate_achievements(uid),
            "upcoming_revision": upcoming_revision,
            "daily_mission": daily_mission,
            "weak_spots": weak_spots,
            "conquered_spots": conquered_spots,
            "unread_notifications": unread_notifications,
            "recent_attempts": attempts[:6],
            "heatmap": heatmap,
        }

    # ---------- Notifications Inbox ----------
    @app.get("/api/notifications")
    @login_required
    def list_notifications():
        rows = query_rows(
            "SELECT id, kind, title, body, link_page, is_read, created_at FROM notifications "
            "WHERE user_id = ? ORDER BY id DESC LIMIT 25",
            session["uid"],
        )
        unread = sum(1 for r in rows if not r["is_read"])
        return {"notifications": rows, "unread_count": unread}

    @app.post("/api/notifications/read")
    @login_required
    def mark_notifications_read():
        d = request.get_json(silent=True) or {}
        if d.get("id"):
            run_sql("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?", _safe_int(d["id"], "id"), session["uid"])
        else:
            run_sql("UPDATE notifications SET is_read = 1 WHERE user_id = ?", session["uid"])
        return {"ok": True}

    @app.get("/api/progress")
    @login_required
    def progress_alias():
        return stats()

    @app.get("/api/leaderboard")
    def leaderboard():
        period = request.args.get("period", "all").lower()
        if period not in {"all", "weekly"}:
            period = "all"
        return jsonify(_leaderboard_rows(period)[:12])

    # ---------- AI Study Lab, Concept Map & Spaced Repetition ----------
    @app.get("/api/study-sets")
    @login_required
    def list_study_sets():
        sets = query_rows("SELECT * FROM study_sets WHERE user_id = ? ORDER BY id DESC", session["uid"])
        return {"sets": [_serialize_set(s) for s in sets]}

    @app.post("/api/study-sets")
    @login_required
    @limiter.limit("20 per minute")
    def create_study_set():
        d = json_body("notes")
        notes = str(d["notes"]).strip()[:20000]
        subject = str(d.get("subject") or "General").strip()[:40]
        user = query_rows("SELECT language FROM users WHERE id = ?", session["uid"])[0]
        language = str(d.get("language") or user["language"] or "English")
        custom_title = str(d.get("title") or "").strip()[:64]

        artifacts = generate_study_artifacts(notes, subject=subject, language=language, gemini_fn=gemini_call)
        title = custom_title or artifacts["title"]

        sid = run_sql(
            "INSERT INTO study_sets(user_id, title, subject, language, source_notes, summary_json) VALUES(?,?,?,?,?,?)",
            session["uid"], title, subject, language, notes, json.dumps(artifacts["summary"]),
        ).lastrowid

        concept_ids: dict[str, int] = {}
        for c in artifacts["concepts"]:
            cid = run_sql(
                "INSERT INTO concepts(set_id, name, summary, mastery_score) VALUES(?,?,?,?)",
                sid, c["name"], c["summary"], 0.0,
            ).lastrowid
            concept_ids[c["name"].lower()] = cid

        for edge in artifacts["edges"]:
            s_id = concept_ids.get(edge["source"].lower())
            t_id = concept_ids.get(edge["target"].lower())
            if s_id and t_id and s_id != t_id:
                run_sql(
                    "INSERT INTO concept_edges(set_id, source_concept_id, target_concept_id, relation) VALUES(?,?,?,?)",
                    sid, s_id, t_id, edge.get("relation", "prerequisite"),
                )

        today = datetime.now(timezone.utc).date().isoformat()
        for card in artifacts["cards"]:
            c_link = concept_ids.get(card["concept"].lower())
            run_sql(
                "INSERT INTO flashcards(set_id, concept_id, concept, question, answer, card_type, due_on) VALUES(?,?,?,?,?,?,?)",
                sid, c_link, card["concept"], card["question"], card["answer"], card["card_type"], today,
            )

        created = query_rows("SELECT * FROM study_sets WHERE id = ?", sid)[0]
        return _serialize_set(created), 201

    @app.delete("/api/study-sets/<int:sid>")
    @login_required
    def delete_study_set(sid: int):
        cur = run_sql("DELETE FROM study_sets WHERE id = ? AND user_id = ?", sid, session["uid"])
        if not cur.rowcount:
            abort(404, description="Study set not found.")
        return {"deleted": sid}

    @app.post("/api/study-sets/<int:sid>/cards")
    @login_required
    def add_card_to_set(sid: int):
        sets = query_rows("SELECT * FROM study_sets WHERE id = ? AND user_id = ?", sid, session["uid"])
        if not sets:
            abort(404, description="Study set not found.")
        d = json_body("question", "answer")
        concept = str(d.get("concept") or sets[0]["subject"] or "General").strip()[:56]
        question = str(d["question"]).strip()[:280]
        answer = str(d["answer"]).strip()[:420]
        card_type = str(d.get("card_type") or "concept").strip()[:24]

        c_rows = query_rows("SELECT id FROM concepts WHERE set_id = ? AND LOWER(name) = LOWER(?)", sid, concept)
        if c_rows:
            concept_id = c_rows[0]["id"]
        else:
            concept_id = run_sql(
                "INSERT INTO concepts(set_id, name, summary, mastery_score) VALUES(?,?,?,0.0)",
                sid, concept, answer[:240],
            ).lastrowid

        today = datetime.now(timezone.utc).date().isoformat()
        cid = run_sql(
            "INSERT INTO flashcards(set_id, concept_id, concept, question, answer, card_type, due_on) VALUES(?,?,?,?,?,?,?)",
            sid, concept_id, concept, question, answer, card_type, today,
        ).lastrowid
        return query_rows("SELECT * FROM flashcards WHERE id = ?", cid)[0], 201

    @app.route("/api/cards/<int:cid>", methods=["PATCH", "DELETE"])
    @login_required
    def manage_card(cid: int):
        rows = query_rows(
            "SELECT f.* FROM flashcards f JOIN study_sets s ON s.id = f.set_id WHERE f.id = ? AND s.user_id = ?",
            cid, session["uid"],
        )
        if not rows:
            abort(404, description="Flashcard not found.")
        if request.method == "DELETE":
            run_sql("DELETE FROM flashcards WHERE id = ?", cid)
            return {"deleted": cid}
        d = request.get_json(silent=True) or {}
        question = str(d.get("question") or rows[0]["question"]).strip()[:280]
        answer = str(d.get("answer") or rows[0]["answer"]).strip()[:420]
        concept = str(d.get("concept") or rows[0]["concept"]).strip()[:56]
        if not question or not answer:
            abort(400, description="Question and answer cannot be empty.")
        run_sql("UPDATE flashcards SET question=?, answer=?, concept=? WHERE id=?", question, answer, concept, cid)
        return query_rows("SELECT * FROM flashcards WHERE id = ?", cid)[0]

    @app.get("/api/map/<int:set_id>")
    @login_required
    def get_concept_map(set_id: int):
        sets = query_rows("SELECT * FROM study_sets WHERE id = ? AND user_id = ?", set_id, session["uid"])
        if not sets:
            abort(404, description="Study set not found.")
        s = sets[0]
        nodes = query_rows("SELECT id, name, summary, mastery_score FROM concepts WHERE set_id = ? ORDER BY id", set_id)
        for n in nodes:
            n["mastery_score"] = _recompute_concept_mastery(session["uid"], n["name"], n["id"])
        edges = query_rows(
            "SELECT id, source_concept_id, target_concept_id, relation FROM concept_edges WHERE set_id = ?",
            set_id,
        )
        return {
            "set": {"id": s["id"], "title": s["title"], "subject": s["subject"]},
            "nodes": nodes,
            "edges": edges,
            "weak_spots": _weak_spots_for_user(session["uid"], limit=3),
        }

    @app.get("/api/review/today")
    @login_required
    def review_today():
        uid = session["uid"]
        today_dt = datetime.now(timezone.utc).date()
        today = today_dt.isoformat()
        cards = query_rows(
            "SELECT f.*, s.title AS set_title, s.subject FROM flashcards f "
            "JOIN study_sets s ON s.id = f.set_id WHERE s.user_id = ? ORDER BY f.due_on ASC, f.id ASC",
            uid,
        )
        due_cards = [c for c in cards if (c["due_on"] or today) <= today]
        forecast = []
        for offset in range(7):
            d = (today_dt + timedelta(days=offset)).isoformat()
            cnt = sum(1 for c in cards if (c["due_on"] or today) == d or (offset == 0 and (c["due_on"] or today) < today))
            forecast.append({"date": d, "count": cnt})
        xp_today = query_rows(
            "SELECT COALESCE(SUM(amount), 0) AS s FROM xp_ledger WHERE user_id = ? AND source = 'flashcard' AND created_on = ?",
            uid, today,
        )[0]["s"]
        return {
            "due_cards": due_cards,
            "due_count": len(due_cards),
            "mastered_count": sum(1 for c in cards if c["mastered"] or (c["interval_days"] or 0) >= 21),
            "total_count": len(cards),
            "forecast_7d": forecast,
            "flashcard_xp_today": xp_today,
            "flashcard_xp_cap": 100,
        }

    @app.post("/api/cards/<int:cid>/review")
    @login_required
    def review_card(cid: int):
        d = request.get_json(silent=True) or {}
        grade = str(d.get("grade") or d.get("rating") or "").lower().strip()
        if grade not in {"again", "hard", "good", "easy"}:
            abort(400, description="Grade must be again, hard, good, or easy.")

        rows = query_rows(
            "SELECT f.* FROM flashcards f JOIN study_sets s ON s.id = f.set_id WHERE f.id = ? AND s.user_id = ?",
            cid, session["uid"],
        )
        if not rows:
            abort(404, description="Flashcard not found.")
        card = rows[0]
        today = datetime.now(timezone.utc).date().isoformat()
        next_state = apply_sm2(card, grade)
        run_sql(
            "UPDATE flashcards SET reps=?, interval_days=?, ease=?, mastered=?, last_rating=?, due_on=?, due_at=?, last_reviewed_on=? WHERE id=?",
            next_state["reps"], next_state["interval_days"], next_state["ease"],
            next_state["mastered"], next_state["last_rating"], next_state["due_on"], next_state["due_at"], today, cid,
        )

        xp_gained = 0
        if next_state["mastered"] == 1:
            xp_gained = _award_xp(session["uid"], "flashcard", f"card_mastered:{cid}", 20, daily_cap=100)

        mastery = _recompute_concept_mastery(session["uid"], card["concept"], card.get("concept_id"))
        return {"card_id": cid, "xp_gained": xp_gained, "concept_mastery": mastery, **next_state}

    @app.post("/api/explain")
    @app.post("/api/feynman")
    @login_required
    @limiter.limit("30 per minute")
    def explain_concept():
        d = json_body("text") if "text" in (request.get_json(silent=True) or {}) else json_body("explanation")
        text = str(d.get("text") or d.get("explanation") or "").strip()[:3000]
        if not text:
            abort(400, description="Explanation text is required.")

        concept_id = _safe_int(d["concept_id"], "concept_id") if d.get("concept_id") is not None else None
        concept_name = str(d.get("concept") or "").strip()
        reference = str(d.get("reference") or "").strip()
        set_id = _safe_int(d["set_id"], "set_id") if d.get("set_id") is not None else None

        if concept_id:
            c_rows = query_rows(
                "SELECT c.*, s.user_id, s.source_notes FROM concepts c JOIN study_sets s ON s.id = c.set_id WHERE c.id = ?",
                concept_id,
            )
            if not c_rows or c_rows[0]["user_id"] != session["uid"]:
                abort(404, description="Concept not found.")
            concept_name = c_rows[0]["name"]
            if not reference:
                reference = f"{c_rows[0]['summary']}\n{c_rows[0]['source_notes'][:1200]}".strip()
            set_id = c_rows[0]["set_id"]

        if not concept_name:
            abort(400, description="concept_id or concept is required.")

        user = query_rows("SELECT language FROM users WHERE id = ?", session["uid"])[0]
        res = evaluate_explain(concept_name, reference or concept_name, text, language=user["language"], gemini_fn=gemini_call)

        run_sql(
            "INSERT INTO feynman_logs(user_id, set_id, concept_id, concept, explanation, clarity_score, "
            "correct_points_json, gaps_json, misconceptions_json, follow_up_question, feedback) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            session["uid"], set_id, concept_id, concept_name, text, res["score"],
            json.dumps(res["correct_points"]), json.dumps(res["gaps"]),
            json.dumps(res["misconceptions"]), res["follow_up_question"], res["feedback"],
        )

        today = datetime.now(timezone.utc).date().isoformat()
        ref = f"concept:{concept_id or concept_name.lower()}:{today}"
        xp_gain = _award_xp(session["uid"], "explain", ref, 20 if res["score"] >= 70 else 10)
        new_mastery = _recompute_concept_mastery(session["uid"], concept_name, concept_id)
        return {**res, "xp_gained": xp_gain, "concept_mastery": new_mastery}, 201

    @app.post("/api/extract")
    @login_required
    @limiter.limit("20 per minute")
    def extract_upload():
        file = request.files.get("file")
        if not file or not file.filename:
            abort(400, description="Please choose a file.")
        raw = file.read()
        try:
            text, kind = extract_text_from_upload(file.filename, raw, gemini_fn=gemini_call)
        except ValueError as err:
            if str(err) == "IMAGE_OCR_UNAVAILABLE":
                abort(422, description="Image OCR requires GEMINI_API_KEY or Tesseract binary installed.")
            abort(415, description="Unsupported file type. Upload TXT, MD, PDF, DOCX, PNG, or JPG.")
        except RuntimeError as err:
            abort(500, description=str(err))
        return {"text": text, "kind": kind, "filename": file.filename}

    # ---------- Prompt 7 & 9: Smarter Live Study Rooms ----------
    @app.route("/api/rooms", methods=["GET", "POST"])
    @login_required
    def rooms():
        if request.method == "POST":
            d = json_body("name")
            name = str(d["name"]).strip()[:80]
            topic = str(d.get("topic") or "Open Study").strip()[:60]
            desc = str(d.get("description") or "Collaborative thinking space").strip()[:140]
            mode = str(d.get("mode") or "normal").lower()
            if mode not in {"normal", "socratic"}:
                mode = "normal"
            rid = run_sql(
                "INSERT INTO rooms(owner_id, name, topic, description, mode) VALUES(?,?,?,?,?)",
                session["uid"], name, topic, desc, mode,
            ).lastrowid
            run_sql("INSERT INTO room_members(room_id, user_id) VALUES(?,?)", rid, session["uid"])
            return {"id": rid, "name": name, "topic": topic, "description": desc, "mode": mode, "members": 1}, 201

        return jsonify(query_rows(
            "SELECT r.id, r.name, r.topic, r.description, r.mode, r.focus_active, "
            "r.pomodoro_started_at, r.pomodoro_duration_sec, COUNT(m.user_id) AS members, "
            "EXISTS(SELECT 1 FROM room_members rm WHERE rm.room_id = r.id AND rm.user_id = ?) AS joined "
            "FROM rooms r LEFT JOIN room_members m ON m.room_id = r.id "
            "GROUP BY r.id ORDER BY r.id DESC",
            session["uid"],
        ))

    @app.patch("/api/rooms/<int:rid>/mode")
    @login_required
    def update_room_mode(rid: int):
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", rid, session["uid"]):
            abort(403, description="Join the room first.")
        d = json_body("mode")
        mode = str(d["mode"]).lower()
        if mode not in {"normal", "socratic"}:
            abort(400, description="Room mode must be normal or socratic.")
        run_sql("UPDATE rooms SET mode = ? WHERE id = ?", mode, rid)
        return {"id": rid, "mode": mode}

    @app.post("/api/rooms/<int:rid>/join")
    @login_required
    def join_room_api(rid: int):
        if not query_rows("SELECT 1 FROM rooms WHERE id = ?", rid):
            abort(404, description="Study room not found.")
        run_sql("INSERT OR IGNORE INTO room_members(room_id, user_id) VALUES(?,?)", rid, session["uid"])
        return {"ok": True}

    @app.post("/api/rooms/<int:rid>/pomodoro")
    @login_required
    def room_pomodoro_api(rid: int):
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", rid, session["uid"]):
            abort(403, description="Join the room first.")
        d = request.get_json(silent=True) or {}
        action = d.get("action", "start")
        if action == "stop":
            run_sql("UPDATE rooms SET focus_active = 0, pomodoro_started_at = NULL WHERE id = ?", rid)
            payload = {"room_id": rid, "focus_active": False, "pomodoro_started_at": None, "duration_sec": 1500}
        else:
            dur = max(60, min(3600, _safe_int(d.get("duration_sec") or 1500, "duration_sec")))
            now_iso = datetime.now(timezone.utc).isoformat()
            run_sql(
                "UPDATE rooms SET focus_active = 1, pomodoro_started_at = ?, pomodoro_duration_sec = ? WHERE id = ?",
                now_iso, dur, rid,
            )
            payload = {"room_id": rid, "focus_active": True, "pomodoro_started_at": now_iso, "duration_sec": dur}
        socketio.emit("pomodoro_sync", payload, to=f"room_{rid}")
        return payload

    @app.route("/api/rooms/<int:rid>/messages", methods=["GET", "POST"])
    @login_required
    @limiter.limit("60 per minute")
    def room_messages(rid: int):
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", rid, session["uid"]):
            abort(403, description="Join this room first.")

        if request.method == "POST":
            d = json_body("body")
            body = str(d["body"]).strip()[:1200]
            msg_type = str(d.get("msg_type") or "chat").strip()[:20]
            mid = run_sql(
                "INSERT INTO messages(room_id, user_id, msg_type, body) VALUES(?,?,?,?)",
                rid, session["uid"], msg_type, body,
            ).lastrowid

            room_info = query_rows("SELECT mode, topic FROM rooms WHERE id = ?", rid)[0]
            user = query_rows("SELECT name, language FROM users WHERE id = ?", session["uid"])[0]
            socketio.emit("new_message", {"room_id": rid, "id": mid, "name": user["name"], "body": body}, to=f"room_{rid}")

            if d.get("ask_ai"):
                is_socratic = (d.get("ai_mode") == "socratic") or (room_info["mode"] == "socratic" and d.get("ai_mode") != "explain")
                recent = query_rows(
                    "SELECT COALESCE(u.name, 'MindMate AI') AS name, m.body FROM messages m "
                    "LEFT JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.id DESC LIMIT 5",
                    rid,
                )
                ctx = "\n".join(f"{r['name']}: {r['body']}" for r in reversed(recent))
                lang = user["language"]
                if is_socratic:
                    prompt = (
                        f"Respond in {lang}. Return JSON `{{\"hint\": \"1 guiding question + small clue\", \"full_answer\": \"complete clear answer\"}}` "
                        f"for this discussion:\n{ctx}"
                    )
                    hint_text = (
                        f"Socratic hint on “{body[:70]}”: identify the core rule or bottleneck first, then check what changes if one condition is removed."
                    )
                    full_ans = (
                        f"Full answer: break “{body[:80]}” into definition, step-by-step mechanism, and one boundary case where it fails."
                    )
                    raw = gemini_call(prompt, True)
                    if raw:
                        try:
                            parsed = _safe_json_loads(raw)
                            hint_text = str(parsed.get("hint") or hint_text)
                            full_ans = str(parsed.get("full_answer") or full_ans)
                        except Exception:
                            pass
                    ai_mid = run_sql(
                        "INSERT INTO messages(room_id, user_id, msg_type, body, hidden_answer) VALUES(?,?,?,?,?)",
                        rid, None, "ai", hint_text, full_ans,
                    ).lastrowid
                    socketio.emit("new_message", {"room_id": rid, "id": ai_mid, "name": "MindMate AI"}, to=f"room_{rid}")
                else:
                    reply = gemini_call(f"Respond briefly in {lang} as a study mentor:\n{ctx}") or (
                        f"Explanation: connect “{body[:70]}” to its underlying principle and test it with one concrete example."
                    )
                    ai_mid = run_sql(
                        "INSERT INTO messages(room_id, user_id, msg_type, body) VALUES(?,?,?,?)",
                        rid, None, "ai", reply,
                    ).lastrowid
                    socketio.emit("new_message", {"room_id": rid, "id": ai_mid, "name": "MindMate AI"}, to=f"room_{rid}")

            return {"id": mid}, 201

        limit = max(1, min(100, _safe_int(request.args.get("limit", 40), "limit")))
        before_id = request.args.get("before_id")
        if before_id and str(before_id).isdigit():
            msgs = query_rows(
                "SELECT m.id, m.user_id, COALESCE(u.name, 'MindMate AI') AS name, m.msg_type, m.body, "
                "m.hidden_answer, m.helpful_count, m.pinned, m.sent_at, "
                "EXISTS(SELECT 1 FROM message_votes mv WHERE mv.message_id = m.id AND mv.user_id = ?) AS voted "
                "FROM messages m LEFT JOIN users u ON u.id = m.user_id "
                "WHERE m.room_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?",
                session["uid"], rid, int(before_id), limit,
            )
            msgs.reverse()
        else:
            msgs = query_rows(
                "SELECT m.id, m.user_id, COALESCE(u.name, 'MindMate AI') AS name, m.msg_type, m.body, "
                "m.hidden_answer, m.helpful_count, m.pinned, m.sent_at, "
                "EXISTS(SELECT 1 FROM message_votes mv WHERE mv.message_id = m.id AND mv.user_id = ?) AS voted "
                "FROM messages m LEFT JOIN users u ON u.id = m.user_id "
                "WHERE m.room_id = ? ORDER BY m.id DESC LIMIT ?",
                session["uid"], rid, limit,
            )
            msgs.reverse()
        return jsonify(msgs)

    @app.post("/api/messages/<int:mid>/helpful")
    @login_required
    def toggle_helpful(mid: int):
        msgs = query_rows("SELECT id, room_id, user_id, helpful_count FROM messages WHERE id = ?", mid)
        if not msgs:
            abort(404, description="Message not found.")
        msg = msgs[0]
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", msg["room_id"], session["uid"]):
            abort(403, description="Join the room to endorse messages.")
        if msg["user_id"] == session["uid"]:
            abort(403, description="You cannot vote your own message helpful.")
        try:
            run_sql("INSERT INTO message_votes(message_id, user_id) VALUES(?,?)", mid, session["uid"])
        except sqlite3.IntegrityError:
            abort(409, description="You already endorsed this message.")
        run_sql("UPDATE messages SET helpful_count = helpful_count + 1 WHERE id = ?", mid)
        if msg["user_id"]:
            run_sql("UPDATE users SET helpful_count = helpful_count + 1, total_xp = total_xp + 25 WHERE id = ?", msg["user_id"])
            voter_name = query_rows("SELECT name FROM users WHERE id = ?", session["uid"])[0]["name"]
            _notify(msg["user_id"], "xp", "+25 XP Helpful Endorsement", f"{voter_name} marked your explanation helpful in a Study Circle.", "rooms")
        cnt = query_rows("SELECT helpful_count FROM messages WHERE id = ?", mid)[0]["helpful_count"]
        return {"helpful_count": cnt, "xp_awarded": 25 if msg["user_id"] else 0}

    @app.post("/api/messages/<int:mid>/pin")
    @login_required
    def toggle_pin(mid: int):
        msgs = query_rows("SELECT id, room_id, pinned FROM messages WHERE id = ?", mid)
        if not msgs:
            abort(404, description="Message not found.")
        msg = msgs[0]
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", msg["room_id"], session["uid"]):
            abort(403, description="Join the room first.")
        new_pin = 0 if msg["pinned"] else 1
        run_sql("UPDATE messages SET pinned = ? WHERE id = ?", new_pin, mid)
        return {"pinned": bool(new_pin)}

    @app.route("/api/rooms/<int:rid>/polls", methods=["GET", "POST"])
    @login_required
    def room_polls(rid: int):
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", rid, session["uid"]):
            abort(403, description="Join this room first.")
        if request.method == "POST":
            d = json_body("question", "options")
            opts = [str(o).strip()[:100] for o in (d["options"] or []) if str(o).strip()][:4]
            if len(opts) < 2:
                abort(400, description="Provide at least 2 poll options.")
            pid = run_sql(
                "INSERT INTO room_polls(room_id, user_id, question, options_json) VALUES(?,?,?,?)",
                rid, session["uid"], str(d["question"]).strip()[:180], json.dumps(opts),
            ).lastrowid
            socketio.emit("poll_update", {"room_id": rid, "poll_id": pid}, to=f"room_{rid}")
            return {"id": pid}, 201

        polls = query_rows(
            "SELECT p.*, u.name AS author_name FROM room_polls p JOIN users u ON u.id = p.user_id "
            "WHERE p.room_id = ? ORDER BY p.id DESC LIMIT 5",
            rid,
        )
        for p in polls:
            opts = json.loads(p["options_json"])
            votes = query_rows("SELECT option_idx, user_id FROM room_poll_votes WHERE poll_id = ?", p["id"])
            counts = [sum(1 for v in votes if v["option_idx"] == idx) for idx in range(len(opts))]
            my_vote = next((v["option_idx"] for v in votes if v["user_id"] == session["uid"]), None)
            p["options"] = opts
            p["counts"] = counts
            p["total_votes"] = len(votes)
            p["my_vote"] = my_vote
        return jsonify(polls)

    @app.post("/api/polls/<int:pid>/vote")
    @login_required
    def vote_room_poll(pid: int):
        d = request.get_json(silent=True) or {}
        if "option_idx" not in d:
            abort(400, description="option_idx is required.")
        polls = query_rows("SELECT * FROM room_polls WHERE id = ?", pid)
        if not polls:
            abort(404, description="Poll not found.")
        p = polls[0]
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", p["room_id"], session["uid"]):
            abort(403, description="Join this room first.")
        opts = json.loads(p["options_json"])
        idx = _safe_int(d["option_idx"], "option_idx")
        if idx < 0 or idx >= len(opts):
            abort(400, description="Invalid option index.")
        run_sql(
            "INSERT INTO room_poll_votes(poll_id, user_id, option_idx) VALUES(?,?,?) "
            "ON CONFLICT(poll_id, user_id) DO UPDATE SET option_idx = excluded.option_idx",
            pid, session["uid"], idx,
        )
        socketio.emit("poll_update", {"room_id": p["room_id"], "poll_id": pid}, to=f"room_{p['room_id']}")
        return {"ok": True, "option_idx": idx}

    @app.post("/api/rooms/<int:rid>/summarize")
    @login_required
    @limiter.limit("15 per minute")
    def summarize_room(rid: int):
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", rid, session["uid"]):
            abort(403, description="Join the room first.")
        room = query_rows("SELECT name FROM rooms WHERE id = ?", rid)[0]
        msgs = query_rows(
            "SELECT COALESCE(u.name, 'MindMate AI') AS name, m.msg_type, m.body FROM messages m "
            "LEFT JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.id DESC LIMIT 25",
            rid,
        )
        msgs.reverse()
        user = query_rows("SELECT language FROM users WHERE id = ?", session["uid"])[0]
        res = summarize_chat_messages(msgs, room["name"], language=user["language"], gemini_fn=gemini_call)
        return res

    @app.post("/api/rooms/<int:rid>/to-flashcards")
    @login_required
    @limiter.limit("15 per minute")
    def room_to_flashcards(rid: int):
        if not query_rows("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?", rid, session["uid"]):
            abort(403, description="Join the room first.")
        room = query_rows("SELECT name, topic FROM rooms WHERE id = ?", rid)[0]
        msgs = query_rows(
            "SELECT body FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 12",
            rid,
        )
        notes = "\n".join(m["body"] for m in reversed(msgs) if len(m["body"].strip()) > 12)
        if not notes:
            abort(400, description="Not enough chat messages to build flashcards.")
        user = query_rows("SELECT language FROM users WHERE id = ?", session["uid"])[0]
        artifacts = generate_study_artifacts(notes, subject=room["topic"], language=user["language"], gemini_fn=gemini_call)
        sid = run_sql(
            "INSERT INTO study_sets(user_id, title, subject, language, source_notes, summary_json) VALUES(?,?,?,?,?,?)",
            session["uid"], f"{room['name']} Chat Deck", room["topic"], user["language"], notes, json.dumps(artifacts["summary"]),
        ).lastrowid
        concept_ids: dict[str, int] = {}
        for c in artifacts["concepts"]:
            cid = run_sql("INSERT INTO concepts(set_id, name, summary) VALUES(?,?,?)", sid, c["name"], c["summary"]).lastrowid
            concept_ids[c["name"].lower()] = cid
        for edge in artifacts["edges"]:
            s_id = concept_ids.get(edge["source"].lower())
            t_id = concept_ids.get(edge["target"].lower())
            if s_id and t_id and s_id != t_id:
                run_sql(
                    "INSERT INTO concept_edges(set_id, source_concept_id, target_concept_id, relation) VALUES(?,?,?,?)",
                    sid, s_id, t_id, edge.get("relation", "prerequisite"),
                )
        today = datetime.now(timezone.utc).date().isoformat()
        for card in artifacts["cards"]:
            run_sql(
                "INSERT INTO flashcards(set_id, concept_id, concept, question, answer, card_type, due_on) VALUES(?,?,?,?,?,?,?)",
                sid, concept_ids.get(card["concept"].lower()), card["concept"], card["question"], card["answer"], card["card_type"], today,
            )
        return _serialize_set(query_rows("SELECT * FROM study_sets WHERE id = ?", sid)[0]), 201

    # ---------- Prompt 2: Adaptive Timed Exam Engine ----------
    def _shuffle_question(q_row: dict[str, Any]) -> tuple[dict[str, Any], list[int]]:
        opts = json.loads(q_row["options"])
        indices = list(range(len(opts)))
        random.shuffle(indices)
        shuffled_opts = [opts[i] for i in indices]
        return {
            "id": q_row["id"],
            "subject": q_row["subject"],
            "difficulty": q_row["difficulty"],
            "concept": q_row["concept"],
            "q": q_row["body"],
            "o": shuffled_opts,
        }, indices

    @app.post("/api/exam/start")
    @login_required
    def start_exam():
        d = request.get_json(silent=True) or {}
        subject = str(d.get("subject") or "All").strip()
        mode = str(d.get("mode") or "adaptive").lower().strip()
        duration_sec = max(60, min(900, _safe_int(d.get("duration_sec") or 300, "duration_sec")))

        if mode == "ranked":
            existing = query_rows(
                "SELECT 1 FROM attempts WHERE user_id = ? AND mode = 'ranked' AND taken_on = DATE('now')",
                session["uid"],
            )
            if existing:
                abort(409, description="Today's ranked exam is already complete.")

        if subject and subject != "All":
            pool = query_rows("SELECT * FROM questions WHERE subject = ?", subject)
        else:
            pool = query_rows("SELECT * FROM questions")
        if not pool:
            abort(404, description="No questions found for this subject.")

        medium = [q for q in pool if q["difficulty"] == 2] or pool
        first_q = random.choice(medium)
        q_payload, perm = _shuffle_question(first_q)

        now = datetime.now(timezone.utc)
        expires_at = (now + timedelta(seconds=duration_sec)).isoformat()
        sess_id = run_sql(
            "INSERT INTO exam_sessions(user_id, subject, mode, started_at, expires_at, served_ids_json, option_maps_json, current_difficulty) "
            "VALUES(?,?,?,?,?,?,?,?)",
            session["uid"], subject, mode, now.isoformat(), expires_at,
            json.dumps([first_q["id"]]), json.dumps({str(first_q["id"]): perm}), 2,
        ).lastrowid

        return {
            "session_id": sess_id,
            "total_questions": min(5, len(pool)),
            "expires_at": expires_at,
            "remaining_sec": duration_sec,
            "question_number": 1,
            "question": q_payload,
        }, 201

    @app.post("/api/exam/practice-from-notes")
    @login_required
    @limiter.limit("20 per minute")
    def start_practice_from_notes():
        d = json_body("set_id")
        sets = query_rows("SELECT * FROM study_sets WHERE id = ? AND user_id = ?", _safe_int(d["set_id"], "set_id"), session["uid"])
        if not sets:
            abort(404, description="Study set not found.")
        s = sets[0]
        qs = generate_practice_questions_from_notes(s["source_notes"], subject=s["subject"], language=s["language"], gemini_fn=gemini_call)
        if not qs:
            abort(400, description="Not enough notes to generate practice questions.")
        # Assign synthetic negative IDs for session-stored note questions
        stored_qs = []
        served_ids = []
        opt_maps = {}
        for idx, q in enumerate(qs, start=1):
            qid = -idx
            indices = list(range(len(q["options"])))
            random.shuffle(indices)
            stored_qs.append({**q, "id": qid, "difficulty": 2})
            served_ids.append(qid)
            opt_maps[str(qid)] = indices

        now = datetime.now(timezone.utc)
        expires_at = (now + timedelta(seconds=600)).isoformat()
        sess_id = run_sql(
            "INSERT INTO exam_sessions(user_id, subject, mode, started_at, expires_at, served_ids_json, option_maps_json, questions_json) "
            "VALUES(?,?,?,?,?,?,?,?)",
            session["uid"], s["subject"], "practice_notes", now.isoformat(), expires_at,
            json.dumps(served_ids), json.dumps(opt_maps), json.dumps(stored_qs),
        ).lastrowid

        first = stored_qs[0]
        perm = opt_maps[str(first["id"])]
        return {
            "session_id": sess_id,
            "total_questions": len(stored_qs),
            "expires_at": expires_at,
            "remaining_sec": 600,
            "question_number": 1,
            "counts_for_leaderboard": False,
            "question": {
                "id": first["id"],
                "subject": first["subject"],
                "difficulty": 2,
                "concept": first["concept"],
                "q": first["body"],
                "o": [first["options"][i] for i in perm],
            },
        }, 201

    @app.post("/api/exam/answer")
    @login_required
    def answer_exam_question():
        d = json_body("session_id", "question_id")
        if "picked_index" not in d:
            abort(400, description="picked_index is required.")
        sess_id = _safe_int(d["session_id"], "session_id")
        qid = _safe_int(d["question_id"], "question_id")
        picked_idx = _safe_int(d["picked_index"], "picked_index")
        conf = str(d.get("confidence") or "sure").lower()

        rows = query_rows("SELECT * FROM exam_sessions WHERE id = ? AND user_id = ?", sess_id, session["uid"])
        if not rows:
            abort(404, description="Exam session not found.")
        sess = rows[0]
        if sess["status"] != "active":
            abort(409, description="Exam session already closed.")
        if datetime.now(timezone.utc) > datetime.fromisoformat(sess["expires_at"]):
            run_sql("UPDATE exam_sessions SET status = 'expired' WHERE id = ?", sess_id)
            abort(408, description="Exam timer expired; late answers are rejected.")

        served_ids = json.loads(sess["served_ids_json"])
        if qid not in served_ids:
            abort(400, description="Question was not served in this exam session.")

        opt_maps = json.loads(sess["option_maps_json"])
        answers = json.loads(sess["answers_json"])
        conf_map = json.loads(sess["confidence_json"])

        if str(qid) in answers:
            abort(409, description="Question already answered.")
        perm = opt_maps.get(str(qid), [])
        if picked_idx < 0 or picked_idx >= len(perm):
            abort(400, description="Invalid picked_index for this question.")

        answers[str(qid)] = picked_idx
        conf_map[str(qid)] = conf

        if sess["mode"] == "practice_notes":
            custom_qs = json.loads(sess["questions_json"])
            idx_pos = served_ids.index(qid)
            if idx_pos + 1 < len(custom_qs):
                nq = custom_qs[idx_pos + 1]
                perm = opt_maps[str(nq["id"])]
                run_sql("UPDATE exam_sessions SET answers_json=?, confidence_json=? WHERE id=?", json.dumps(answers), json.dumps(conf_map), sess_id)
                return {
                    "done": False,
                    "question_number": idx_pos + 2,
                    "question": {"id": nq["id"], "subject": nq["subject"], "difficulty": 2, "concept": nq["concept"], "q": nq["body"], "o": [nq["options"][i] for i in perm]},
                }
            run_sql("UPDATE exam_sessions SET answers_json=?, confidence_json=? WHERE id=?", json.dumps(answers), json.dumps(conf_map), sess_id)
            return {"done": True}

        q_row = query_rows("SELECT * FROM questions WHERE id = ?", qid)[0]
        orig_picked = opt_maps[str(qid)][picked_idx] if 0 <= picked_idx < len(opt_maps[str(qid)]) else -1
        is_correct = orig_picked == q_row["correct"]
        next_diff = min(3, sess["current_difficulty"] + 1) if is_correct else max(1, sess["current_difficulty"] - 1)

        subject = sess["subject"]
        if subject and subject != "All":
            pool = query_rows("SELECT * FROM questions WHERE subject = ?", subject)
        else:
            pool = query_rows("SELECT * FROM questions")

        target_total = min(5, len(pool))
        unseen = [q for q in pool if q["id"] not in served_ids]
        if len(served_ids) < target_total and unseen:
            unseen.sort(key=lambda q: (abs(q["difficulty"] - next_diff), random.random()))
            next_q = unseen[0]
            q_payload, perm = _shuffle_question(next_q)
            served_ids.append(next_q["id"])
            opt_maps[str(next_q["id"])] = perm
            run_sql(
                "UPDATE exam_sessions SET served_ids_json=?, option_maps_json=?, answers_json=?, confidence_json=?, current_difficulty=? WHERE id=?",
                json.dumps(served_ids), json.dumps(opt_maps), json.dumps(answers), json.dumps(conf_map), next_diff, sess_id,
            )
            return {"done": False, "question_number": len(served_ids), "question": q_payload}

        run_sql(
            "UPDATE exam_sessions SET answers_json=?, confidence_json=?, current_difficulty=? WHERE id=?",
            json.dumps(answers), json.dumps(conf_map), next_diff, sess_id,
        )
        return {"done": True}

    @app.post("/api/exam/tab-switch")
    @login_required
    def log_tab_switch():
        d = json_body("session_id")
        sess_id = _safe_int(d["session_id"], "session_id")
        run_sql("UPDATE exam_sessions SET tab_switches = tab_switches + 1 WHERE id = ? AND user_id = ? AND status = 'active'", sess_id, session["uid"])
        rows = query_rows("SELECT tab_switches FROM exam_sessions WHERE id = ? AND user_id = ?", sess_id, session["uid"])
        return {"tab_switches": rows[0]["tab_switches"] if rows else 0}

    @app.post("/api/exam/submit")
    @login_required
    def submit_exam():
        d = json_body("session_id")
        sess_id = _safe_int(d["session_id"], "session_id")
        rows = query_rows("SELECT * FROM exam_sessions WHERE id = ? AND user_id = ?", sess_id, session["uid"])
        if not rows:
            abort(404, description="Exam session not found.")
        sess = rows[0]
        if sess["status"] != "active":
            abort(409, description="Exam session already submitted or expired.")

        now = datetime.now(timezone.utc)
        if now > datetime.fromisoformat(sess["expires_at"]):
            run_sql("UPDATE exam_sessions SET status = 'expired' WHERE id = ?", sess_id)
            abort(408, description="Server exam timer expired; submission rejected.")

        served_ids = json.loads(sess["served_ids_json"])
        opt_maps = json.loads(sess["option_maps_json"])
        answers = {**json.loads(sess["answers_json"]), **(d.get("answers") or {})}
        conf_map = {**json.loads(sess["confidence_json"]), **(d.get("confidence") or {})}

        if sess["mode"] == "practice_notes":
            q_lookup = {q["id"]: q for q in json.loads(sess["questions_json"])}
        else:
            placeholders = ",".join("?" for _ in served_ids)
            q_lookup = {
                q["id"]: {**q, "options": json.loads(q["options"])}
                for q in query_rows(f"SELECT * FROM questions WHERE id IN ({placeholders})", *served_ids)
            }

        score = 0
        review = []
        calibration = {"true_mastery": 0, "illusion": 0, "lucky_guess": 0, "aware_gap": 0}
        concept_results: list[tuple[str, str, int]] = []

        for qid in served_ids:
            q = q_lookup.get(qid)
            if not q:
                continue
            perm = opt_maps.get(str(qid), [0, 1, 2, 3])
            picked_shuffled = answers.get(str(qid))
            orig_picked = perm[picked_shuffled] if isinstance(picked_shuffled, int) and 0 <= picked_shuffled < len(perm) else -1
            is_correct = orig_picked == q["correct"]
            if is_correct:
                score += 1
            conf = str(conf_map.get(str(qid)) or "sure").lower()
            confident = conf == "confident"
            if is_correct and confident:
                calibration["true_mastery"] += 1
            elif is_correct:
                calibration["lucky_guess"] += 1
            elif confident:
                calibration["illusion"] += 1
            else:
                calibration["aware_gap"] += 1

            correct_shuffled_idx = perm.index(q["correct"]) if q["correct"] in perm else q["correct"]
            review.append({
                "id": qid,
                "subject": q["subject"],
                "concept": q["concept"],
                "question": q["body"],
                "options": [q["options"][i] for i in perm],
                "picked": picked_shuffled,
                "correct": correct_shuffled_idx,
                "is_correct": is_correct,
                "confidence": conf,
                "explanation": q["explanation"],
            })
            concept_results.append((q["concept"], q["subject"], 1 if is_correct else 0))

        duration_sec = max(1, int((now - datetime.fromisoformat(sess["started_at"])).total_seconds()))
        counts_lb = 0 if sess["mode"] == "practice_notes" else 1
        total = len(review)

        run_sql("UPDATE exam_sessions SET status = 'submitted' WHERE id = ?", sess_id)
        att_id = run_sql(
            "INSERT INTO attempts(user_id, session_id, subject, mode, score, total, duration_sec, tab_switches, calibration_json, counts_for_leaderboard) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            session["uid"], sess_id, sess["subject"], sess["mode"], score, total, duration_sec, sess["tab_switches"], json.dumps(calibration), counts_lb,
        ).lastrowid

        for cname, subj, ok in concept_results:
            run_sql(
                "INSERT INTO attempt_concept_stats(attempt_id, user_id, concept, subject, is_correct) VALUES(?,?,?,?,?)",
                att_id, session["uid"], cname, subj, ok,
            )
            _recompute_concept_mastery(session["uid"], cname)

        xp_gain = (score * 20) if counts_lb else 0
        if xp_gain:
            _award_xp(session["uid"], "exam", f"attempt:{att_id}", xp_gain)

        return {
            "attempt_id": att_id,
            "score": score,
            "total": total,
            "xp": xp_gain,
            "counts_for_leaderboard": bool(counts_lb),
            "duration_sec": duration_sec,
            "tab_switches": sess["tab_switches"],
            "calibration": calibration,
            "review": review,
            "weak_spots": _weak_spots_for_user(session["uid"], limit=3),
        }

    # ---------- Focus Timer ----------
    @app.post("/api/focus")
    @login_required
    def log_focus():
        d = json_body("minutes")
        minutes = max(1, min(180, _safe_int(d["minutes"], "minutes")))
        label = str(d.get("label") or "Deep Study").strip()[:60]
        room_id = d.get("room_id")
        run_sql("INSERT INTO focus_logs(user_id, room_id, minutes, label) VALUES(?,?,?,?)", session["uid"], room_id, minutes, label)
        run_sql("UPDATE users SET focus_minutes = focus_minutes + ? WHERE id = ?", minutes, session["uid"])
        return {"minutes": minutes}, 201

    # ---------- Prompt 8: Trustworthy Peer Tutoring + Admin Verification + Jitsi + Ratings ----------
    @app.route("/api/tutors", methods=["GET", "POST"])
    @login_required
    def tutors():
        if request.method == "POST":
            return apply_tutor()
        rows = query_rows(
            "SELECT t.user_id AS id, u.name, u.role_title, u.helpful_count, t.subjects, t.bio, t.availability, t.price, t.verified, "
            "COALESCE((SELECT ROUND(AVG(r.rating), 1) FROM tutor_reviews r WHERE r.tutor_id = t.user_id), 0) AS avg_rating, "
            "COALESCE((SELECT COUNT(*) FROM bookings b WHERE b.tutor_id = t.user_id AND b.status = 'completed'), 0) AS sessions_completed "
            "FROM tutor_profiles t JOIN users u ON u.id = t.user_id "
            "WHERE t.verified = 1 ORDER BY avg_rating DESC, sessions_completed DESC, u.helpful_count DESC"
        )
        for r in rows:
            r["slots"] = query_rows(
                "SELECT id, day_label, time_label FROM tutor_slots WHERE tutor_id = ? AND is_booked = 0 ORDER BY id",
                r["id"],
            )
        return jsonify(rows)

    @app.post("/api/tutors/apply")
    @login_required
    def apply_tutor():
        d = json_body("subject", "price") if "subject" in (request.get_json(silent=True) or {}) else json_body("subjects", "price")
        subject = str(d.get("subject") or d.get("subjects") or "").strip()[:120]
        primary_subj = subject.split("·")[0].split(",")[0].strip()

        # Per-subject eligibility: >= 80% on at least 2 official exams (exclude practice_notes)
        qualifying = query_rows(
            "SELECT id, score, total FROM attempts WHERE user_id = ? AND LOWER(subject) = LOWER(?) "
            "AND counts_for_leaderboard = 1 AND mode != 'practice_notes' "
            "AND total > 0 AND (score * 100.0 / total) >= 80.0",
            session["uid"], primary_subj,
        )
        if len(qualifying) < 2:
            abort(403, description=f"Eligibility requires scoring ≥ 80% on at least 2 exams in {primary_subj} (found {len(qualifying)}/2).")

        try:
            price = int(d["price"])
            if price <= 0:
                raise ValueError
        except (TypeError, ValueError):
            abort(400, description="Price must be a positive integer.")

        bio = str(d.get("bio") or "Happy to help peers clarify concepts.").strip()[:240]
        avail = str(d.get("availability") or "Weekdays · Evenings").strip()[:80]
        try:
            run_sql(
                "INSERT INTO tutor_profiles(user_id, subjects, bio, availability, price, verified) VALUES(?,?,?,?,?,0)",
                session["uid"], subject, bio, avail, price,
            )
        except sqlite3.IntegrityError:
            run_sql(
                "UPDATE tutor_profiles SET subjects=?, bio=?, availability=?, price=?, verified=0 WHERE user_id=?",
                subject, bio, avail, price, session["uid"],
            )
        return {"ok": True, "verified": False, "subject": primary_subj}, 201

    @app.route("/api/tutors/slots", methods=["GET", "POST"])
    @login_required
    def tutor_slots_api():
        if request.method == "POST":
            if not query_rows("SELECT 1 FROM tutor_profiles WHERE user_id = ?", session["uid"]):
                abort(403, description="Apply as a tutor first.")
            d = json_body("day_label", "time_label")
            sid = run_sql(
                "INSERT INTO tutor_slots(tutor_id, day_label, time_label) VALUES(?,?,?)",
                session["uid"], str(d["day_label"]).strip()[:40], str(d["time_label"]).strip()[:40],
            ).lastrowid
            return {"id": sid}, 201
        return jsonify(query_rows("SELECT * FROM tutor_slots WHERE tutor_id = ? ORDER BY id", session["uid"]))

    @app.get("/api/admin/tutors")
    @admin_required
    def admin_list_tutors():
        return jsonify(query_rows(
            "SELECT t.user_id AS id, u.name, u.email, t.subjects, t.bio, t.price, t.verified, t.created_at "
            "FROM tutor_profiles t JOIN users u ON u.id = t.user_id ORDER BY t.verified ASC, t.created_at DESC"
        ))

    @app.post("/api/admin/tutors/<int:tid>/verify")
    @admin_required
    def admin_verify_tutor(tid: int):
        d = request.get_json(silent=True) or {}
        approve = bool(d.get("verified", True))
        if not query_rows("SELECT 1 FROM tutor_profiles WHERE user_id = ?", tid):
            abort(404, description="Tutor application not found.")
        now_iso = datetime.now(timezone.utc).isoformat() if approve else None
        run_sql("UPDATE tutor_profiles SET verified = ?, verified_at = ? WHERE user_id = ?", 1 if approve else 0, now_iso, tid)
        _notify(
            tid,
            "tutor",
            "Peer Mentor Verified!" if approve else "Peer Mentor Status Updated",
            "Faculty Admin approved your mentor profile — you are now live in Peer Mentoring." if approve else "Your peer mentor listing is currently paused.",
            "tutors",
        )
        return {"user_id": tid, "verified": approve}

    @app.route("/api/bookings", methods=["GET", "POST"])
    @login_required
    def bookings():
        if request.method == "POST":
            d = json_body("tutor_id")
            tid = _safe_int(d["tutor_id"], "tutor_id")
            if tid == session["uid"]:
                abort(400, description="Self-booking is not allowed.")
            tutor = query_rows("SELECT price FROM tutor_profiles WHERE user_id = ? AND verified = 1", tid)
            if not tutor:
                abort(404, description="This tutor is not verified yet.")

            slot_id = _safe_int(d["slot_id"], "slot_id") if d.get("slot_id") else None
            slot_text = str(d.get("slot") or "Flexible · 30 min").strip()[:60]
            if slot_id:
                s_rows = query_rows("SELECT * FROM tutor_slots WHERE id = ? AND tutor_id = ? AND is_booked = 0", slot_id, tid)
                if not s_rows:
                    abort(409, description="Selected time slot is unavailable.")
                slot_text = f"{s_rows[0]['day_label']} · {s_rows[0]['time_label']}"
                run_sql("UPDATE tutor_slots SET is_booked = 1 WHERE id = ?", slot_id)

            topic = str(d.get("topic") or "Concept Clarification").strip()[:120]
            amount = int(tutor[0]["price"])
            key = os.environ.get("RAZORPAY_KEY_ID")
            secret = os.environ.get("RAZORPAY_KEY_SECRET")
            order_id = None
            if key and secret:
                import razorpay  # type: ignore
                order_id = razorpay.Client(auth=(key, secret)).order.create(
                    {"amount": amount * 100, "currency": "INR"}
                )["id"]

            bid = run_sql(
                "INSERT INTO bookings(tutor_id, student_id, slot_id, topic, slot, amount, order_id, status) VALUES(?,?,?,?,?,?,?,?)",
                tid, session["uid"], slot_id, topic, slot_text, amount, order_id, "requested",
            ).lastrowid
            student_name = query_rows("SELECT name FROM users WHERE id = ?", session["uid"])[0]["name"]
            _notify(tid, "booking", "New Mentoring Request", f"{student_name} requested a session on {topic} ({slot_text}).", "tutors")
            return {"booking_id": bid, "order_id": order_id, "key": key, "amount": amount, "status": "requested"}, 201

        rows = query_rows(
            "SELECT b.*, ut.name AS tutor_name, us.name AS student_name, "
            "EXISTS(SELECT 1 FROM tutor_reviews tr WHERE tr.booking_id = b.id) AS reviewed "
            "FROM bookings b "
            "JOIN users ut ON ut.id = b.tutor_id "
            "JOIN users us ON us.id = b.student_id "
            "WHERE b.student_id = ? OR b.tutor_id = ? ORDER BY b.id DESC",
            session["uid"], session["uid"],
        )
        return jsonify(rows)

    @app.post("/api/payments/verify")
    @login_required
    def verify_payment():
        d = json_body("razorpay_order_id", "razorpay_payment_id", "razorpay_signature")
        secret = os.environ.get("RAZORPAY_KEY_SECRET")
        if not secret:
            abort(503, description="Razorpay verification keys are not configured.")
        msg = f"{d['razorpay_order_id']}|{d['razorpay_payment_id']}"
        expected = hmac.new(secret.encode(), msg.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected.encode(), str(d["razorpay_signature"]).encode()):
            abort(400, description="Invalid payment signature.")
        b_rows = query_rows(
            "SELECT id, status FROM bookings WHERE order_id = ? AND student_id = ?",
            d["razorpay_order_id"], session["uid"],
        )
        if not b_rows:
            abort(404, description="Matching booking for this order was not found.")
        if b_rows[0]["status"] != "requested":
            abort(409, description="Booking payment was already processed or closed.")
        meet_link = f"https://meet.jit.si/mindmate-{secrets.token_hex(5)}"
        run_sql("UPDATE bookings SET status = 'paid', meet_link = ? WHERE id = ?", meet_link, b_rows[0]["id"])
        return {"status": "paid", "meet_link": meet_link}

    @app.post("/api/bookings/<int:bid>/confirm")
    @login_required
    def confirm_booking(bid: int):
        b_rows = query_rows("SELECT * FROM bookings WHERE id = ?", bid)
        if not b_rows:
            abort(404, description="Booking not found.")
        b = b_rows[0]
        if session["uid"] not in (b["tutor_id"], b["student_id"]):
            abort(403, description="Not authorized for this booking.")
        if b["status"] in ("completed", "declined"):
            abort(409, description="Cannot confirm a closed booking.")
        if os.environ.get("RAZORPAY_KEY_ID") and os.environ.get("RAZORPAY_KEY_SECRET") and b["status"] == "requested":
            abort(409, description="Payment verification is required before confirming this session.")
        meet_link = b["meet_link"] or f"https://meet.jit.si/mindmate-{secrets.token_hex(5)}"
        run_sql("UPDATE bookings SET status = 'confirmed', meet_link = ? WHERE id = ?", meet_link, bid)
        _notify(b["student_id"], "booking", "Mentoring Session Confirmed", f"Your Jitsi room is ready for {b['topic']}.", "tutors")
        _notify(b["tutor_id"], "booking", "Mentoring Session Confirmed", f"Confirmed {b['topic']} — Jitsi room created.", "tutors")
        return {"id": bid, "status": "confirmed", "meet_link": meet_link}

    @app.post("/api/bookings/<int:bid>/decline")
    @login_required
    def decline_booking(bid: int):
        b_rows = query_rows("SELECT * FROM bookings WHERE id = ?", bid)
        if not b_rows:
            abort(404, description="Booking not found.")
        b = b_rows[0]
        if session["uid"] not in (b["tutor_id"], b["student_id"]):
            abort(403, description="Not authorized for this booking.")
        if b["status"] in ("completed", "declined"):
            abort(409, description="Cannot confirm a closed booking.")
        if os.environ.get("RAZORPAY_KEY_ID") and os.environ.get("RAZORPAY_KEY_SECRET") and b["status"] == "requested":
            abort(409, description="Payment verification is required before confirming this session.")
        if b["status"] in ("completed", "declined"):
            abort(409, description="Booking is already closed.")
        run_sql("UPDATE bookings SET status = 'declined' WHERE id = ?", bid)
        if b.get("slot_id"):
            run_sql("UPDATE tutor_slots SET is_booked = 0 WHERE id = ?", b["slot_id"])
        other_uid = b["student_id"] if session["uid"] == b["tutor_id"] else b["tutor_id"]
        _notify(other_uid, "booking", "Session Request Updated", f"Booking for {b['topic']} was declined/cancelled.", "tutors")
        return {"id": bid, "status": "declined"}

    @app.post("/api/bookings/<int:bid>/complete")
    @login_required
    def complete_and_review_booking(bid: int):
        b_rows = query_rows("SELECT * FROM bookings WHERE id = ?", bid)
        if not b_rows:
            abort(404, description="Booking not found.")
        b = b_rows[0]
        if b["student_id"] != session["uid"]:
            abort(403, description="Only the student who booked can complete and rate this session.")
        if b["status"] not in ("confirmed", "paid", "completed"):
            abort(409, description="Booking must be confirmed or paid before completing.")
        d = request.get_json(silent=True) or {}
        run_sql("UPDATE bookings SET status = 'completed' WHERE id = ?", bid)
        if "rating" in d:
            rating = max(1, min(5, _safe_int(d["rating"], "rating")))
            comment = str(d.get("comment") or "").strip()[:300]
            try:
                run_sql(
                    "INSERT INTO tutor_reviews(booking_id, tutor_id, student_id, rating, comment) VALUES(?,?,?,?,?)",
                    bid, b["tutor_id"], session["uid"], rating, comment,
                )
            except sqlite3.IntegrityError:
                abort(409, description="This session was already rated.")
        return {"id": bid, "status": "completed"}

    # ---------- SocketIO Real-time Focus & Study Rooms ----------
    @socketio.on("join_room")
    def on_join_room(data):
        rid = int((data or {}).get("room_id") or 0)
        uname = str((data or {}).get("user_name") or "Learner")
        if not rid:
            return
        sio_join(f"room_{rid}")
        _ROOM_PRESENCE.setdefault(rid, {})[request.sid] = uname
        emit("presence_update", {"room_id": rid, "online": list(_ROOM_PRESENCE[rid].values())}, to=f"room_{rid}")

    @socketio.on("leave_room")
    def on_leave_room(data):
        rid = int((data or {}).get("room_id") or 0)
        if not rid:
            return
        sio_leave(f"room_{rid}")
        if rid in _ROOM_PRESENCE:
            _ROOM_PRESENCE[rid].pop(request.sid, None)
            emit("presence_update", {"room_id": rid, "online": list(_ROOM_PRESENCE[rid].values())}, to=f"room_{rid}")

    @socketio.on("typing")
    def on_typing(data):
        rid = int((data or {}).get("room_id") or 0)
        uname = str((data or {}).get("user_name") or "Someone")
        if rid:
            emit("typing_indicator", {"room_id": rid, "user_name": uname}, to=f"room_{rid}", include_self=False)

    @socketio.on("disconnect")
    def on_disconnect():
        for rid, members in list(_ROOM_PRESENCE.items()):
            if request.sid in members:
                members.pop(request.sid, None)
                emit("presence_update", {"room_id": rid, "online": list(members.values())}, to=f"room_{rid}")

    init_db()
    return app


app = create_app()

if __name__ == "__main__":
    socketio.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", 5000)), debug=False, allow_unsafe_werkzeug=True)
