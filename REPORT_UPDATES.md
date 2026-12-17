# MindMate Project Report Updates (Chapters 2, 4, 5, 7 & 5-Min Viva Demo Script)

## 1. Updated Chapter 2.2 — Functional Requirements & Status

| Feature | Status |
| :--- | :--- |
| Registration, login, logout, CSRF & rate limiting | Connected; tested (Flask-Limiter + X-CSRF-Token + security headers) |
| Flashcards, SM-2 spaced repetition & 100 XP/day cap | Connected; tested (mastered at `interval_days >= 21`, 7-day due forecast) |
| Knowledge Map & Weak-Spot Radar (8–15 concepts) | Connected; tested (`vis-network` + Canvas fallback; closed-loop actions) |
| Explain It Back (Feynman mode + Web Speech API mic) | Connected; tested (`/api/explain` + daily per-concept XP rule) |
| PDF, DOCX & Image OCR extraction | Connected; tested (`PyPDF2`, `python-docx`/XML, Gemini Vision / `pytesseract`) |
| Live Study Circles (Socket.IO, Socratic mode, +25 XP votes) | Connected; tested (presence, typing, synced Pomodoro, chat→cards, summarize) |
| Adaptive Timed Exam Engine & Integrity Audit | Connected; tested (36 seeded questions, server shuffle/timer, tab-switch log, 0-XP note practice) |
| Verified Peer Mentoring, Admin Panel & Jitsi Meet | Connected; tested (`/admin` verification, per-subject 2×80% eligibility, slots, Jitsi, 1–5 ratings) |
| Real Stats, Streak, Global Rank, Mastery & Achievements | Connected; tested (`/api/stats`, `/api/leaderboard` weekly/all-time, 84-day heatmap) |
| PWA Offline Mode & Multilingual Support (EN/HI/BN) | Connected; tested (`manifest.json`, `sw.js`, offline review sync queue) |

---

## 2. Updated Chapter 4 — Database Design & Mermaid ER Diagram

```mermaid
erDiagram
    USERS ||--o{ STUDY_SETS : creates
    USERS ||--o{ XP_LEDGER : earns
    USERS ||--o{ EXAM_SESSIONS : takes
    USERS ||--o{ ATTEMPTS : records
    USERS ||--o{ FOCUS_LOGS : logs
    USERS ||--o{ USER_ACHIEVEMENTS : unlocks
    USERS ||--o| TUTOR_PROFILES : applies
    USERS ||--o{ BOOKINGS : books
    STUDY_SETS ||--o{ CONCEPTS : contains
    STUDY_SETS ||--o{ CONCEPT_EDGES : links
    STUDY_SETS ||--o{ FLASHCARDS : holds
    CONCEPTS ||--o{ FLASHCARDS : tags
    CONCEPTS ||--o{ FEYNMAN_LOGS : evaluates
    ROOMS ||--o{ ROOM_MEMBERS : has
    ROOMS ||--o{ MESSAGES : stores
    MESSAGES ||--o{ MESSAGE_VOTES : receives
    TUTOR_PROFILES ||--o{ TUTOR_SLOTS : publishes
    TUTOR_PROFILES ||--o{ BOOKINGS : accepts
    BOOKINGS ||--o| TUTOR_REVIEWS : receives
    ACHIEVEMENTS ||--o{ USER_ACHIEVEMENTS : grants
```

### Updated Data Dictionary Additions
- `users`: added `is_admin`, `language`, `calm_mode`, `helpful_count`, `focus_minutes`
- `xp_ledger`: `id, user_id, source, ref_key, amount, created_on` (enforces 100/day flashcard cap and once-per-card/concept rules)
- `concepts` & `concept_edges`: `id, set_id, name, summary, mastery_score`, `source_concept_id, target_concept_id, relation`
- `flashcards`: added `concept_id, ease, interval_days, due_on, reps, last_reviewed_on`
- `feynman_logs`: added `concept_id, correct_points_json, gaps_json, misconceptions_json, follow_up_question`
- `rooms`: added `mode ('normal'|'socratic'), focus_active, pomodoro_started_at, pomodoro_duration_sec`
- `messages` & `message_votes`: added `hidden_answer, helpful_count, pinned` and unique `(message_id, user_id)` vote tracking
- `questions` & `exam_sessions` & `attempt_concept_stats`: `difficulty, concept, started_at, expires_at, served_ids_json, option_maps_json, tab_switches`
- `achievements` & `user_achievements`: dynamic achievement rules catalog and unlock timestamps
- `tutor_slots` & `tutor_reviews` & `bookings.meet_link`: slot booking, Jitsi links, and 1–5 star ratings
- `notifications`, `password_resets`, `room_polls`, `room_poll_votes`: persistent activity inbox, OTP-style password resets, and live Study Circle polls

---

## 3. Updated Chapter 5.1 — API Connection Map

| Page Action | API Call | Tables / Service |
| :--- | :--- | :--- |
| CSRF Token & Health | `GET /api/csrf`, `GET /api/health` | Session security |
| Dashboard Stats & Weak-Spot Radar | `GET /api/stats` | `users, attempts, flashcards, concepts, achievements, focus_logs` |
| Generate Study Set & Concept Map | `POST /api/study-sets`, `GET /api/map/{set_id}` | `study_sets, concepts, concept_edges, flashcards`, Gemini |
| SM-2 Review & 7-Day Forecast | `POST /api/cards/{id}/review`, `GET /api/review/today` | `flashcards, xp_ledger, concepts` |
| Explain It Back (Voice/Text) | `POST /api/explain` | `feynman_logs, concepts, xp_ledger`, Gemini |
| Adaptive Timed Exam & Tab Log | `POST /api/exam/start`, `/answer`, `/tab-switch`, `/submit` | `questions, exam_sessions, attempts, attempt_concept_stats` |
| Practice Exam From Notes | `POST /api/exam/practice-from-notes` | `study_sets, exam_sessions` (0 XP) |
| Live Study Circles & Socratic AI | `GET/POST /api/rooms/{id}/messages`, `/summarize`, `/to-flashcards` | `rooms, messages, message_votes`, Socket.IO |
| Peer Mentoring, Slots, Jitsi & Admin | `/api/tutors/apply`, `/slots`, `/admin/tutors/{id}/verify`, `/bookings/{id}/confirm`, `/complete` | `tutor_profiles, tutor_slots, bookings, tutor_reviews`, Razorpay, Jitsi |

---

## 4. Updated Chapter 7 — Automated Test Suite (`test_app.py`)
Added automated verification (13 pytest cases) for: JSON error codes (`400/401/403/404/409/415/429`), CSRF enforcement, rate limiting, security headers, real `/api/stats` + flashcard streak persistence (`last_reviewed_on`) + achievements + 100 XP/day flashcard cap, SM-2 mastery threshold (`interval_days >= 21`), `/api/map/<set_id>` closed-loop nodes, `/api/explain` daily cap, adaptive 5-question exam + duplicate-answer guard + late submit rejection (`408`) + tab-switch logging + 0-XP note practice, Socratic rooms + no self-votes (`403`) + room summarize + chat-to-flashcards with prerequisite edges, per-subject `>=80% × 2` official-exam tutor eligibility, `/admin` verification, self-booking block (`400`), booking state guards, Jitsi link generation, and 1–5 booking ratings.

---

## 5. 5-Minute Viva Demo Script (Walking the Closed Loop)

- **0:00–0:45 — Hook & Problem**: *"Quizlet has cards, Discord has rooms, and Chegg has tutors — MindMate connects them into one closed loop: **Weak Spot → Flashcards → Study Circle → Peer Tutor**, tracked on one record."* Log in with **Aarav Chatterjee** (`aarav.chatterjee@mindmate.edu`).
- **0:45–1:45 — Weak-Spot Radar & Knowledge Map**: Point out the **Weak-Spot Radar** on Studio Home (`Deadlock` at ~20% mastery from a prior missed exam). Open **Knowledge Lab → Knowledge Map** (`vis-network` red→green nodes) and click `Deadlock` to show the 5 closed-loop actions.
- **1:45–2:45 — Flashcards (SM-2) + Explain It Back (Voice/Text)**: Click **Review Cards** on `Deadlock`, flip and grade with SM-2 (`interval >= 21d` awards mastery XP up to 100/day). Switch to **Explain Back**, click **Speak Answer** (or type plain words), and evaluate clarity (`score`, `correct_points`, `gaps`, `follow_up_question`) watching mastery climb live.
- **2:45–3:45 — Socratic Study Circle & Live Socket.IO**: Click **Study Circle** from the map/radar to land in *Systems & DBMS Circle* (`Socratic` mode). Send a question + **Ask MindMate AI** to show the guiding hint + **Reveal Full Answer**, demonstrate **Summarise Room** and **Make Flashcards from Chat**, and show synced room Pomodoro focus.
- **3:45–4:30 — Adaptive Exam & Integrity**: Launch **Adaptive Exam** (Computer Science), point out server-shuffled options, adaptive difficulty jump, server timer, and tab-switch flag, plus **Practice from Notes (0 XP)**.
- **4:30–5:00 — Verified Tutoring, Admin & Jitsi**: Open **Peer Mentoring**, book Arjun Shah with an open slot, click **Confirm & Generate Jitsi** to show the live `meet.jit.si` link, complete & leave a 5-star rating; optionally click **Admin Demo** to show `/admin` verification UI replacing manual SQLite edits.
