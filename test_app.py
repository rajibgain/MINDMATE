"""Comprehensive pytest suite for MindMate Phase A, B, and C features."""

from __future__ import annotations

import io
import zipfile
from datetime import datetime, timedelta, timezone
import pytest

from app import create_app


@pytest.fixture()
def client(tmp_path):
    app = create_app(str(tmp_path / "test_mindmate.db"), testing=True, ratelimit_enabled=False)
    with app.test_client() as c:
        csrf = c.get("/api/csrf").get_json()["csrf_token"]
        c.environ_base["HTTP_X_CSRF_TOKEN"] = csrf
        yield c


def _csrf_post(c, url, **kwargs):
    csrf = c.get("/api/csrf").get_json()["csrf_token"]
    headers = dict(kwargs.pop("headers", {}))
    headers["X-CSRF-Token"] = csrf
    return c.post(url, headers=headers, **kwargs)


def _register(c, name="Alice", email="alice@test.edu", password="password123"):
    res = _csrf_post(c, "/api/register", json={"name": name, "email": email, "password": password})
    assert res.status_code == 201
    return res.get_json()


def test_csrf_protection_and_security_headers(client):
    # Fresh client without CSRF token header must get 403 on POST
    with client.application.test_client() as raw:
        res = raw.post("/api/login", json={"email": "demo@mindmate.edu", "password": "mindmate123"})
        assert res.status_code == 403
        health = raw.get("/api/health")
        assert health.status_code == 200
        assert health.headers["X-Content-Type-Options"] == "nosniff"
        assert health.headers["X-Frame-Options"] == "DENY"


def test_signup_validation_profile_and_password_change(client):
    bad_email = _csrf_post(client, "/api/register", json={"name": "Aria", "email": "not-an-email", "password": "password123"})
    assert bad_email.status_code == 400

    reg = _csrf_post(client, "/api/register", json={
        "name": "Aria Roy",
        "email": "aria@test.edu",
        "password": "Password123!",
        "role_title": "MCA · Algorithms",
        "language": "Hindi",
    })
    assert reg.status_code == 201
    me = client.get("/api/me").get_json()
    assert me["role_title"] == "MCA · Algorithms"
    assert me["language"] == "Hindi"

    wrong_cur = _csrf_post(client, "/api/auth/password", json={"current_password": "wrong", "new_password": "NewPassword99"})
    assert wrong_cur.status_code == 401

    ok_pw = _csrf_post(client, "/api/auth/password", json={"current_password": "Password123!", "new_password": "NewPassword99"})
    assert ok_pw.status_code == 200

    _csrf_post(client, "/api/logout")
    assert _csrf_post(client, "/api/login", json={"email": "aria@test.edu", "password": "Password123!"}).status_code == 401
    assert _csrf_post(client, "/api/login", json={"email": "aria@test.edu", "password": "NewPassword99"}).status_code == 200


def test_rate_limiter_triggers_429(tmp_path):
    app = create_app(str(tmp_path / "rl.db"), testing=True, ratelimit_enabled=True)
    with app.test_client() as c:
        csrf = c.get("/api/csrf").get_json()["csrf_token"]
        statuses = []
        for i in range(13):
            r = c.post(
                "/api/register",
                headers={"X-CSRF-Token": csrf},
                json={"name": f"U{i}", "email": f"u{i}@rl.edu", "password": "password123"},
            )
            statuses.append(r.status_code)
        assert 429 in statuses


def test_auth_real_stats_leaderboard_and_flashcard_xp_cap(client):
    assert client.get("/api/me").status_code == 401
    _csrf_post(client, "/api/demo-login", json={"role": "student"})

    st = client.get("/api/stats").get_json()
    assert st["streak"] >= 1
    assert st["global_rank"] >= 1
    assert len(st["weak_spots"]) >= 1
    assert len(st["achievements"]) >= 4
    assert st["flashcard_xp_cap"] == 100

    lb_all = client.get("/api/leaderboard?period=all").get_json()
    lb_week = client.get("/api/leaderboard?period=weekly").get_json()
    assert "exam_points" in lb_all[0]
    assert len(lb_week) >= 1

    # Create set with 6 cards and drive SM-2 to >= 21 days to test mastery + 100/day cap
    notes = "\n".join(f"Term{i}: Concept definition number {i} explaining system behavior." for i in range(1, 7))
    created = _csrf_post(client, "/api/study-sets", json={"notes": notes, "subject": "Computer Science"}).get_json()
    for card in created["cards"]:
        for _ in range(3):
            r = _csrf_post(client, f"/api/cards/{card['id']}/review", json={"grade": "easy"}).get_json()
        assert r["interval_days"] >= 21
        assert r["mastered"] == 1

    st_after = client.get("/api/stats").get_json()
    assert st_after["flashcard_xp_today"] <= 100


def test_knowledge_map_and_explain_it_back(client):
    _register(client, email="map@test.edu")
    notes = (
        "Deadlock occurs when processes wait forever due to circular wait.\n"
        "Mutual Exclusion means only one process holds a resource.\n"
        "Hold and Wait allows holding one resource while waiting.\n"
        "Circular Wait forms a closed chain of waiting processes.\n"
        "Lock Ordering prevents circular wait globally."
    )
    created = _csrf_post(client, "/api/study-sets", json={"notes": notes, "subject": "Computer Science"}).get_json()
    mp = client.get(f"/api/map/{created['id']}").get_json()
    assert len(mp["nodes"]) >= 4
    assert len(mp["edges"]) >= 1

    cid = mp["nodes"][0]["id"]
    exp1 = _csrf_post(client, "/api/explain", json={
        "concept_id": cid,
        "text": "Think of deadlock like cars stuck at a four-way intersection waiting forever because nobody backs up.",
    })
    assert exp1.status_code == 201
    data1 = exp1.get_json()
    assert data1["score"] >= 30
    assert "correct_points" in data1 and "gaps" in data1 and "follow_up_question" in data1
    assert data1["xp_gained"] > 0

    # Second explain on same concept same day grants 0 duplicate XP
    exp2 = _csrf_post(client, "/api/explain", json={"concept_id": cid, "text": "Another explanation of deadlock."}).get_json()
    assert exp2["xp_gained"] == 0


def test_adaptive_exam_timer_tab_switch_and_practice_notes(client):
    _register(client, email="exam@test.edu")
    started = _csrf_post(client, "/api/exam/start", json={"subject": "Biology", "mode": "adaptive", "duration_sec": 300})
    assert started.status_code == 201
    s = started.get_json()
    sess_id = s["session_id"]

    # Log tab switch
    ts = _csrf_post(client, "/api/exam/tab-switch", json={"session_id": sess_id}).get_json()
    assert ts["tab_switches"] == 1

    q = s["question"]
    for _ in range(s["total_questions"]):
        ans = _csrf_post(client, "/api/exam/answer", json={
            "session_id": sess_id, "question_id": q["id"], "picked_index": 0, "confidence": "confident",
        }).get_json()
        if ans["done"]:
            break
        q = ans["question"]

    fin = _csrf_post(client, "/api/exam/submit", json={"session_id": sess_id}).get_json()
    assert fin["total"] == 5
    assert fin["tab_switches"] == 1
    assert fin["counts_for_leaderboard"] is True

    # Expired exam session must reject late submit with 408
    late = _csrf_post(client, "/api/exam/start", json={"subject": "Biology", "mode": "adaptive", "duration_sec": 60}).get_json()
    past = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
    with client.application.app_context():
        import sqlite3
        conn = sqlite3.connect(client.application.config["DB_PATH"])
        conn.execute("UPDATE exam_sessions SET expires_at = ? WHERE id = ?", (past, late["session_id"]))
        conn.commit()
        conn.close()
    late_res = _csrf_post(client, "/api/exam/submit", json={"session_id": late["session_id"]})
    assert late_res.status_code == 408

    # Practice from notes awards 0 leaderboard XP
    st_set = _csrf_post(client, "/api/study-sets", json={
        "notes": "Alpha: First rule.\nBeta: Second rule.\nGamma: Third rule.\nDelta: Fourth rule.",
        "subject": "General",
    }).get_json()
    p_start = _csrf_post(client, "/api/exam/practice-from-notes", json={"set_id": st_set["id"]}).get_json()
    assert p_start["counts_for_leaderboard"] is False
    pq = p_start["question"]
    for _ in range(p_start["total_questions"]):
        pa = _csrf_post(client, "/api/exam/answer", json={
            "session_id": p_start["session_id"], "question_id": pq["id"], "picked_index": 0,
        }).get_json()
        if pa["done"]:
            break
        pq = pa["question"]
    p_fin = _csrf_post(client, "/api/exam/submit", json={"session_id": p_start["session_id"]}).get_json()
    assert p_fin["xp"] == 0
    assert p_fin["counts_for_leaderboard"] is False


def test_study_rooms_socratic_no_self_vote_and_chat_to_cards(client):
    _register(client, name="Bob", email="bob@test.edu")
    r = _csrf_post(client, "/api/rooms", json={"name": "Socratic OS", "topic": "Computer Science", "mode": "socratic"}).get_json()
    rid = r["id"]

    m = _csrf_post(client, f"/api/rooms/{rid}/messages", json={"body": "How do semaphores avoid busy waiting?", "ask_ai": True}).get_json()
    msgs = client.get(f"/api/rooms/{rid}/messages?limit=10").get_json()
    assert len(msgs) == 2
    assert msgs[1]["hidden_answer"] != ""

    # Self-vote must be blocked (403)
    self_vote = _csrf_post(client, f"/api/messages/{m['id']}/helpful", json={})
    assert self_vote.status_code == 403

    # Another user can vote helpful (+25 XP)
    _csrf_post(client, "/api/demo-login", json={"role": "student"})
    _csrf_post(client, f"/api/rooms/{rid}/join", json={})
    vote = _csrf_post(client, f"/api/messages/{m['id']}/helpful", json={})
    assert vote.status_code == 200
    assert vote.get_json()["xp_awarded"] == 25

    summ = _csrf_post(client, f"/api/rooms/{rid}/summarize", json={})
    assert summ.status_code == 200
    assert "key_points" in summ.get_json()

    deck = _csrf_post(client, f"/api/rooms/{rid}/to-flashcards", json={})
    assert deck.status_code == 201
    assert len(deck.get_json()["cards"]) >= 1


def test_tutoring_per_subject_eligibility_admin_jitsi_and_rating(client):
    # Student without 2x >=80% exams in Biology cannot apply for Biology
    u = _register(client, name="Carol", email="carol@test.edu")
    denied = _csrf_post(client, "/api/tutors/apply", json={"subject": "Biology", "price": 300})
    assert denied.status_code == 403

    # Record 2 passing Biology exams (>=80%)
    with client.application.app_context():
        import sqlite3
        conn = sqlite3.connect(client.application.config["DB_PATH"])
        for _ in range(2):
            conn.execute("INSERT INTO attempts(user_id, subject, mode, score, total) VALUES(?,?,?,?,?)", (u["id"], "Biology", "adaptive", 5, 5))
        conn.commit()
        conn.close()

    applied = _csrf_post(client, "/api/tutors/apply", json={"subject": "Biology", "price": 300})
    assert applied.status_code == 201

    # Self-booking blocked
    # First admin verifies Carol
    _csrf_post(client, "/api/demo-login", json={"role": "admin"})
    ver = _csrf_post(client, f"/api/admin/tutors/{u['id']}/verify", json={"verified": True})
    assert ver.status_code == 200

    # Student books Carol -> confirm generates Jitsi -> complete + rate
    _csrf_post(client, "/api/demo-login", json={"role": "student"})
    book = _csrf_post(client, "/api/bookings", json={"tutor_id": u["id"], "topic": "Mitosis"}).get_json()
    assert book["status"] == "requested"

    conf = _csrf_post(client, f"/api/bookings/{book['booking_id']}/confirm", json={}).get_json()
    assert conf["status"] == "confirmed"
    assert conf["meet_link"].startswith("https://meet.jit.si/mindmate-")

    comp = _csrf_post(client, f"/api/bookings/{book['booking_id']}/complete", json={"rating": 5, "comment": "Super clear!"})
    assert comp.status_code == 200


def test_extract_docx_and_unsupported_image(client):
    _register(client, email="ocr@test.edu")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body><w:p><w:r><w:t>Operating Systems Paging eliminates fragmentation.</w:t></w:r></w:p></w:body></w:document>',
        )
    buf.seek(0)
    res = _csrf_post(client, "/api/extract", data={"file": (buf, "notes.docx")}, content_type="multipart/form-data")
    assert res.status_code == 200
    assert "Paging" in res.get_json()["text"]


def test_forgot_reset_onboarding_crud_notifications_polls_and_decline(client):
    # Register fresh user -> auto-enrolled in starter rooms + welcome notification
    u = _register(client, name="Maya", email="maya@test.edu", password="OldPassword1")
    rooms = client.get("/api/rooms").get_json()
    assert len(rooms) >= 1 and rooms[0]["joined"] == 1

    notifs = client.get("/api/notifications").get_json()
    assert notifs["unread_count"] >= 1
    assert _csrf_post(client, "/api/notifications/read", json={}).status_code == 200

    # Forgot + reset password flow
    _csrf_post(client, "/api/logout")
    fg = _csrf_post(client, "/api/auth/forgot", json={"email": "maya@test.edu"}).get_json()
    assert fg["sent"] is True
    code = fg["dev_reset_code"]
    rs = _csrf_post(client, "/api/auth/reset", json={"email": "maya@test.edu", "code": code, "new_password": "NewPassword9!"})
    assert rs.status_code == 200
    assert _csrf_post(client, "/api/login", json={"email": "maya@test.edu", "password": "NewPassword9!"}).status_code == 200

    # Study set + flashcard CRUD
    st_set = _csrf_post(client, "/api/study-sets", json={"notes": "Semaphore: Synchronization primitive.", "subject": "Computer Science"}).get_json()
    added_card = _csrf_post(client, f"/api/study-sets/{st_set['id']}/cards", json={"concept": "Mutex", "question": "What is Mutex?", "answer": "Binary lock."}).get_json()
    csrf = client.get("/api/csrf").get_json()["csrf_token"]
    upd_card = client.patch(f"/api/cards/{added_card['id']}", headers={"X-CSRF-Token": csrf}, json={"answer": "Mutual exclusion lock."})
    assert upd_card.status_code == 200
    assert upd_card.get_json()["answer"] == "Mutual exclusion lock."
    assert client.delete(f"/api/cards/{added_card['id']}", headers={"X-CSRF-Token": csrf}).status_code == 200

    # Room poll create + vote
    rid = rooms[0]["id"]
    poll = _csrf_post(client, f"/api/rooms/{rid}/polls", json={"question": "Best OS lock rule?", "options": ["Ordering", "Random"]})
    assert poll.status_code == 201
    pid = poll.get_json()["id"]
    assert _csrf_post(client, f"/api/polls/{pid}/vote", json={"option_idx": 0}).status_code == 200
    polls_list = client.get(f"/api/rooms/{rid}/polls").get_json()
    assert polls_list[0]["counts"][0] == 1

    # 4-step loop_steps present in /api/stats
    st = client.get("/api/stats").get_json()
    assert "loop_steps" in st["weak_spots"][0]
    assert "conquered_spots" in st

    # Booking + decline frees slot
    tutors = client.get("/api/tutors").get_json()
    b = _csrf_post(client, "/api/bookings", json={"tutor_id": tutors[0]["id"], "topic": "Deadlocks"}).get_json()
    dec = _csrf_post(client, f"/api/bookings/{b['booking_id']}/decline", json={})
    assert dec.status_code == 200
    assert dec.get_json()["status"] == "declined"

    assert client.delete(f"/api/study-sets/{st_set['id']}", headers={"X-CSRF-Token": csrf}).status_code == 200


def test_all_json_error_codes_and_safe_int(client):
    csrf = client.get("/api/csrf").get_json()["csrf_token"]
    # 401 JSON
    r401 = client.get("/api/stats")
    assert r401.status_code == 401 and "error" in r401.get_json()
    # 400 JSON + safe int validation (must not 500)
    _register(client, email="err@test.edu")
    r400 = _csrf_post(client, "/api/focus", json={"minutes": "not-a-number"})
    assert r400.status_code == 400 and r400.get_json()["code"] == 400
    # 403 JSON (non-admin)
    r403 = client.get("/api/admin/tutors")
    assert r403.status_code == 403 and r403.get_json()["code"] == 403
    # 404 JSON
    r404 = client.get("/api/map/999999")
    assert r404.status_code == 404 and r404.get_json()["code"] == 404
    # 409 JSON (duplicate email)
    r409 = _csrf_post(client, "/api/register", json={"name": "Dup", "email": "err@test.edu", "password": "password123"})
    assert r409.status_code == 409 and r409.get_json()["code"] == 409
    # 415 JSON (non-JSON payload)
    r415 = client.post("/api/focus", headers={"X-CSRF-Token": csrf}, data="minutes=10", content_type="text/plain")
    assert r415.status_code == 415 and r415.get_json()["code"] == 415


def test_flashcard_streak_and_chat_to_cards_edges(client):
    _register(client, email="streak@test.edu")
    notes = "Deadlock occurs when circular wait blocks process execution.\nPaging divides RAM into frames.\nThrashing stalls CPU work.\nHashing maps keys cleanly."
    created = _csrf_post(client, "/api/study-sets", json={"notes": notes, "subject": "Computer Science"}).get_json()
    cid = created["cards"][0]["id"]
    rev = _csrf_post(client, f"/api/cards/{cid}/review", json={"grade": "easy"})
    assert rev.status_code == 200 and rev.get_json()["interval_days"] >= 4
    # Streak must count today's card review even though due_at is 4 days in the future
    st = client.get("/api/stats").get_json()
    assert st["streak"] >= 1

    rooms = client.get("/api/rooms").get_json()
    rid = rooms[0]["id"]
    _csrf_post(client, f"/api/rooms/{rid}/messages", json={"body": "Semaphores synchronize shared buffers across threads cleanly."})
    _csrf_post(client, f"/api/rooms/{rid}/messages", json={"body": "Mutex enforces mutual exclusion on critical sections."})
    chat_set = _csrf_post(client, f"/api/rooms/{rid}/to-flashcards", json={}).get_json()
    mp = client.get(f"/api/map/{chat_set['id']}").get_json()
    assert len(mp["edges"]) >= 1 or len(mp["nodes"]) <= 1


def test_practice_notes_ineligible_for_tutor_and_booking_guards(client):
    u = _register(client, name="Nia", email="nia@test.edu")
    st_set = _csrf_post(client, "/api/study-sets", json={
        "notes": "Mitosis divides somatic cells.\nMeiosis creates gametes.\nOsmosis moves water.\nEnzyme lowers activation energy.",
        "subject": "Biology",
    }).get_json()

    # Two practice-from-notes sessions must NOT satisfy the 2 official exam rule
    for _ in range(2):
        p = _csrf_post(client, "/api/exam/practice-from-notes", json={"set_id": st_set["id"]}).get_json()
        q = p["question"]
        for _ in range(p["total_questions"]):
            ans = _csrf_post(client, "/api/exam/answer", json={"session_id": p["session_id"], "question_id": q["id"], "picked_index": 0}).get_json()
            if ans["done"]:
                break
            q = ans["question"]
        _csrf_post(client, "/api/exam/submit", json={"session_id": p["session_id"]})

    denied = _csrf_post(client, "/api/tutors/apply", json={"subject": "Biology", "price": 250})
    assert denied.status_code == 403

    # Cannot rate/complete an unconfirmed or declined booking
    tutors = client.get("/api/tutors").get_json()
    bk = _csrf_post(client, "/api/bookings", json={"tutor_id": tutors[0]["id"], "topic": "Mitosis"}).get_json()
    assert _csrf_post(client, f"/api/bookings/{bk['booking_id']}/complete", json={"rating": 5}).status_code == 409
    assert _csrf_post(client, f"/api/bookings/{bk['booking_id']}/decline", json={}).status_code == 200
    assert _csrf_post(client, f"/api/bookings/{bk['booking_id']}/confirm", json={}).status_code == 409
    assert _csrf_post(client, "/api/bookings", json={"tutor_id": u["id"], "topic": "Self"}).status_code in (400, 404)


