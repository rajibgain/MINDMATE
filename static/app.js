/* MindMate Closed-Loop Studio — Flask + SocketIO + PWA + Standalone Fallback */
"use strict";

const $ = (id) => document.getElementById(id);

const SAMPLES = {
  cs: {
    subject: "Computer Science",
    title: "OS Concurrency & DBMS Core",
    notes:
      "Deadlock occurs when processes wait forever due to mutual exclusion, hold and wait, no preemption, and circular wait.\n" +
      "Third Normal Form (3NF): A relation is in 2NF and has no transitive functional dependencies.\n" +
      "Binary Search is an algorithm that locates a target in a sorted array in O(log n) time.\n" +
      "B-Tree Indexing speeds up range queries by keeping keys sorted in balanced disk pages.\n" +
      "ACID properties guarantee Atomicity, Consistency, Isolation, and Durability in transactions.\n" +
      "Paging divides memory into fixed-size frames to eliminate external fragmentation.\n" +
      "Thrashing happens when a system spends more time swapping pages than executing instructions.\n" +
      "Hashing maps keys into buckets for O(1) average lookup speed."
  },
  bio: {
    subject: "Biology",
    title: "Cell Energetics & Genetics",
    notes:
      "Mitochondria: Organelle that produces ATP through cellular respiration.\n" +
      "Photosynthesis is the process by which green plants convert light energy into chemical energy in chloroplasts.\n" +
      "DNA stores hereditary genetic instructions used in growth, development, and reproduction.\n" +
      "Mitosis produces two genetically identical daughter cells for tissue growth and repair.\n" +
      "Meiosis reduces chromosome number by half to produce four genetically unique gametes.\n" +
      "Osmosis is the passive movement of water molecules across a semipermeable membrane.\n" +
      "Ribosome translates mRNA sequences into polypeptide chains.\n" +
      "Enzyme catalysts lower activation energy to accelerate biochemical reactions."
  }
};

const STOPWORDS = new Set("a an the is are was were be been being in on at to for of by with from as into and or but if then that this these those it its they their which who what when where how why can could will would should has have had do does did not no such more most some many each other than also very through between using produces produce produced converts convert converted stores store stored requires require required keeps keep kept speeds speed used use uses makes make made allows allow allowed reduces reduce halves half process called known given gives takes wait waits waiting happens happen maps map divides occurs occur".split(" "));

const state = {
  backendOnline: false,
  authenticated: false,
  csrfToken: "",
  user: {
    id: 1, name: "Aarav Chatterjee", email: "aarav.chatterjee@mindmate.edu", role_title: "MCA Sem 3 · Techno India Univ",
    is_admin: false, language: "English", calm_mode: false, total_xp: 620, helpful_count: 7, focus_minutes: 170, streak_days: 4
  },
  stats: null,
  studySets: [],
  activeSetId: null,
  cardIndex: 0,
  cardConceptFilter: null,
  activeMapData: null,
  visNetwork: null,
  rooms: [],
  activeRoomId: null,
  messages: [],
  socket: null,
  tutors: [],
  bookings: [],
  leaderboard: [],
  lbPeriod: "all",
  exam: {
    sessionId: null,
    totalQuestions: 5,
    questionNumber: 1,
    currentQ: null,
    pickedIdx: null,
    currentConf: "sure",
    expiresAt: null,
    timerId: null,
    tabSwitches: 0,
    lastWeakSpots: []
  },
  focus: { totalSec: 25 * 60, remainingSec: 25 * 60, running: false, timerId: null },
  roomPomodoroTimerId: null,
  recognition: null,
  listening: false,
  bookingTargetTutor: null,
  ratingTargetBookingId: null,
  graph: { nodes: [], links: [], selectedId: null, dragId: null }
};

/* ---------- Utilities & CSRF API ---------- */
function escapeHTML(str) {
  return String(str ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

function initials(name) {
  const p = String(name || "MM").trim().split(/\s+/);
  return ((p[0]?.[0] || "") + (p[1]?.[0] || p[0]?.[1] || "")).toUpperCase() || "MM";
}

function notify(msg) {
  const box = $("toast");
  box.textContent = msg;
  box.style.display = "block";
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => { box.style.display = "none"; }, 3500);
}

async function ensureCsrf() {
  if (!state.backendOnline || state.csrfToken) return;
  try {
    const res = await fetch("/api/csrf");
    if (res.ok) {
      const d = await res.json();
      state.csrfToken = d.csrf_token || "";
    }
  } catch (_) {}
}

async function api(path, data, method) {
  const m = method || (data !== undefined ? "POST" : "GET");
  const isForm = data instanceof FormData;
  if (m !== "GET" && !state.csrfToken) await ensureCsrf();

  const headers = {};
  if (data !== undefined && !isForm) headers["Content-Type"] = "application/json";
  if (m !== "GET" && state.csrfToken) headers["X-CSRF-Token"] = state.csrfToken;

  const res = await fetch("/api/" + path, {
    method: m,
    headers,
    body: data !== undefined ? (isForm ? data : JSON.stringify(data)) : undefined
  });
  let payload = {};
  try { payload = await res.json(); } catch (_) { payload = {}; }
  if (payload.csrf_token) state.csrfToken = payload.csrf_token;

  if (!res.ok) {
    const errMsg = payload.error || (res.status === 401 ? "Please sign in first." : `Request failed (${res.status})`);
    if (res.status === 401) showAuthGate("signin", errMsg);
    notify(errMsg);
    throw new Error(errMsg);
  }
  return payload;
}

/* ---------- Standalone Local Fallback (for file:// offline open) ---------- */
function localBuildSet(notes, subject = "General", customTitle = "") {
  const lines = notes.split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/^[\s•\-*0-9.)]+/, "").trim()).filter((s) => s.length >= 16);
  const sents = lines.length ? lines : [notes.trim()];
  const freq = {};
  const disp = {};
  for (const m of notes.matchAll(/\b[A-Za-z][A-Za-z0-9\-]{2,}\b/g)) {
    const low = m[0].toLowerCase();
    if (STOPWORDS.has(low)) continue;
    freq[low] = (freq[low] || 0) + (m[0][0] === m[0][0].toUpperCase() ? 2 : 1);
    if (!disp[low]) disp[low] = m[0];
  }
  const terms = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 12).map((x) => disp[x[0]]);
  const cards = sents.slice(0, 10).map((sent, idx) => {
    const today = new Date().toISOString().slice(0, 10);
    const mColon = sent.match(/^([A-Za-z0-9 \-_/()]{2,46}?)\s*[:\-–]\s+(.+)$/);
    if (mColon) return { id: Date.now() + idx, concept: mColon[1].trim(), question: `What is ${mColon[1].trim()}?`, answer: mColon[2].trim(), card_type: "definition", mastered: 0, reps: 0, interval_days: 0, due_on: today };
    const mDef = sent.match(/^([A-Za-z0-9 \-_/()]{2,46}?)\s+(?:is|are|occurs|happens|maps|divides|reduces|translates|lowers|stores)\s+(.+)$/i);
    if (mDef && mDef[1].trim().split(/\s+/).length <= 4 && !STOPWORDS.has(mDef[1].trim().toLowerCase())) {
      const c = mDef[1].trim();
      return { id: Date.now() + idx, concept: c, question: `Explain ${c} from your notes:`, answer: sent, card_type: "concept", mastered: 0, reps: 0, interval_days: 0, due_on: today };
    }
    const mCap = sent.match(/^([A-Z][A-Za-z0-9\-]*(?:\s+[A-Z][A-Za-z0-9\-]*)?)\b/);
    const capCandidate = mCap && !STOPWORDS.has(mCap[1].toLowerCase()) ? mCap[1].trim() : "";
    const t = capCandidate || terms[idx] || `Concept ${idx + 1}`;
    return { id: Date.now() + idx, concept: t, question: `Explain ${t} from your notes:`, answer: sent, card_type: "concept", mastered: 0, reps: 0, interval_days: 0, due_on: today };
  });
  const concepts = [...new Set(cards.map((c) => c.concept))].slice(0, 10).map((name, i) => ({
    id: Date.now() + 100 + i, name, summary: cards.find((c) => c.concept === name)?.answer || name, mastery_score: i === 0 ? 25 : 70
  }));
  const edges = concepts.slice(1).map((c, idx) => ({ id: idx + 1, source_concept_id: concepts[0].id, target_concept_id: c.id, relation: "prerequisite" }));
  return {
    id: Date.now(), title: customTitle || `${subject} · ${terms[0] || "Notes"}`, subject, language: state.user.language || "English",
    source_notes: notes, summary: { takeaways: sents.slice(0, 4), key_terms: terms.slice(0, 8), word_count: notes.split(/\s+/).length, reading_minutes: 1 },
    concepts, edges, cards, mastered_count: 0, due_count: cards.length
  };
}

function seedLocalFallback() {
  try {
    const raw = localStorage.getItem("mindmate_studio_v5");
    if (raw) {
      Object.assign(state, JSON.parse(raw));
      return;
    }
  } catch (_) {}
  const cs = localBuildSet(SAMPLES.cs.notes, "Computer Science", SAMPLES.cs.title);
  const bio = localBuildSet(SAMPLES.bio.notes, "Biology", SAMPLES.bio.title);
  state.studySets = [cs, bio];
  state.activeSetId = cs.id;
  state.rooms = [
    { id: 1, name: "Systems & DBMS Circle", topic: "Computer Science", description: "OS Deadlocks, SQL 3NF normalization & B+ Tree tuning.", mode: "socratic", members: 7, focus_active: 1 },
    { id: 2, name: "Cell Biology & Genetics Lab", topic: "Biology", description: "Cellular respiration, mitosis vs meiosis & enzyme kinetics.", mode: "normal", members: 7, focus_active: 0 },
    { id: 3, name: "Applied Math & Linear Algebra", topic: "Mathematics", description: "Eigenvalues, Bayes' theorem & matrix invertibility.", mode: "socratic", members: 7, focus_active: 1 }
  ];
  state.activeRoomId = 1;
  state._localMsgs = {
    1: [
      { id: 1, name: "Aarav Chatterjee", msg_type: "chat", body: "I keep mixing up Hold & Wait vs Circular Wait when proving deadlock prevention.", hidden_answer: "", helpful_count: 2, pinned: 0, voted: 0 },
      { id: 2, name: "Arjun Shah", msg_type: "chat", body: "3NF quick check: every non-key column must depend on the key, the whole key, and nothing but the key.\n```sql\nCREATE TABLE dept(dept_id INT PRIMARY KEY, dept_name TEXT);\n```", hidden_answer: "", helpful_count: 5, pinned: 1, voted: 0 },
      { id: 3, name: "Sneha Mukherjee", msg_type: "chat", body: "For deadlock prevention, sorting lock IDs (`lock(min(a,b))` then `lock(max(a,b))`) breaks Circular Wait.", hidden_answer: "", helpful_count: 4, pinned: 1, voted: 0 },
      { id: 4, name: "MindMate AI", msg_type: "ai", body: "Socratic prompt: If a thread grabs all locks upfront before running, which Coffman condition did it break?", hidden_answer: "Grabbing all locks upfront eliminates Hold and Wait.", helpful_count: 2, pinned: 0, voted: 0 }
    ],
    2: [{ id: 5, name: "Priya Mehta", msg_type: "chat", body: "Mitosis is photocopying one manual for tissue repair; meiosis is shuffling two decks for genetic variation.", hidden_answer: "", helpful_count: 4, pinned: 1, voted: 0 }],
    3: [{ id: 6, name: "Riya Kapoor", msg_type: "chat", body: "Starting a 25-minute sprint on Matrix Rank & Eigenvalues.", hidden_answer: "", helpful_count: 3, pinned: 0, voted: 0 }]
  };
  state.messages = state._localMsgs[1];
  state.tutors = [
    { id: 3, name: "Arjun Shah", role_title: "Final Yr MCA · Systems & SQL", subjects: "Computer Science · Deadlock · 3NF · SQL Indexing", bio: "Interned on PostgreSQL query optimization. Breaks down OS concurrency step-by-step.", availability: "Tue–Sat · 7:00 PM", price: 250, avg_rating: 5.0, sessions_completed: 2, slots: [{ id: 1, day_label: "Thursday", time_label: "7:30 PM" }] },
    { id: 2, name: "Riya Kapoor", role_title: "M.Sc. Mathematics · Proof Coach", subjects: "Mathematics · Calculus · Linear Algebra · Probability", bio: "Visual-first proof coach for eigenvalues and Bayes' theorem.", availability: "Mon–Fri · 6:00 PM", price: 350, avg_rating: 5.0, sessions_completed: 1, slots: [{ id: 2, day_label: "Friday", time_label: "6:30 PM" }] },
    { id: 4, name: "Priya Mehta", role_title: "M.Sc. Biotech · Genetics Fellow", subjects: "Biology · Cell Respiration · Mitosis · DNA Replication", bio: "Turns dense biochemical pathways into crisp mental models.", availability: "Weekends · 11:00 AM", price: 300, avg_rating: 5.0, sessions_completed: 1, slots: [{ id: 3, day_label: "Saturday", time_label: "11:30 AM" }] },
    { id: 7, name: "Sneha Mukherjee", role_title: "MCA Sem 4 · Algorithms & Python", subjects: "Computer Science · Hashing · BFS · Dynamic Programming", bio: "Placement prep mentor focusing on complexity and graph intuition.", availability: "Mon, Thu · 8:00 PM", price: 280, avg_rating: 0, sessions_completed: 0, slots: [{ id: 4, day_label: "Sunday", time_label: "8:00 PM" }] }
  ];
  state.bookings = [
    { id: 101, student_id: 1, tutor_id: 3, tutor_name: "Arjun Shah", student_name: "Aarav Chatterjee", topic: "Deadlock Prevention & Resource Ordering", slot: "Thursday · 7:30 PM", amount: 250, status: "confirmed", meet_link: "https://meet.jit.si/mindmate-aarav-deadlock", reviewed: 0 },
    { id: 102, student_id: 1, tutor_id: 2, tutor_name: "Riya Kapoor", student_name: "Aarav Chatterjee", topic: "Bayes' Theorem Conditional Probability", slot: "Friday · 6:30 PM", amount: 350, status: "requested", meet_link: "", reviewed: 0 }
  ];
  state.leaderboard = [
    { id: 2, name: "Riya Kapoor", exam_points: 10, accuracy: 100, helpful_count: 19 },
    { id: 3, name: "Arjun Shah", exam_points: 9, accuracy: 90, helpful_count: 16 },
    { id: 7, name: "Sneha Mukherjee", exam_points: 9, accuracy: 90, helpful_count: 12 },
    { id: 4, name: "Priya Mehta", exam_points: 9, accuracy: 90, helpful_count: 13 },
    { id: 1, name: "Aarav Chatterjee", exam_points: 7, accuracy: 70, helpful_count: 7 }
  ];
}

function saveLocalFallback() {
  if (state.backendOnline) return;
  try { localStorage.setItem("mindmate_studio_v5", JSON.stringify({ user: state.user, studySets: state.studySets, activeSetId: state.activeSetId, rooms: state.rooms, _localMsgs: state._localMsgs, bookings: state.bookings })); } catch (_) {}
}

/* ---------- Navigation, Theme, Language, Calm Mode, Command Palette ---------- */
function showPage(pageId) {
  document.querySelectorAll(".page").forEach((el) => el.classList.remove("active"));
  const target = $(pageId);
  if (target) target.classList.add("active");
  document.querySelectorAll(".nav button").forEach((btn) => btn.classList.toggle("active", btn.dataset.page === pageId));
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (pageId === "home") renderMiniGraph();
  if (pageId === "study") {
    loadReviewForecast();
    if ($("tab-graph").style.display !== "none") renderKnowledgeMap();
  }
  if (pageId === "progress") loadStatsAndDashboard();
  if (pageId === "leaderboard") loadLeaderboard();
  if (pageId === "tutors") loadTutorsAndBookings();
  if (pageId === "admin") loadAdminTutors();
}

document.querySelectorAll(".nav button").forEach((btn) => btn.addEventListener("click", () => showPage(btn.dataset.page)));

function openStudyTab(tabName) {
  showPage("study");
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.studytab === tabName));
  document.querySelectorAll(".study-panel").forEach((p) => { p.style.display = "none"; });
  const panel = $("tab-" + tabName);
  if (panel) panel.style.display = "block";
  if (tabName === "graph") setTimeout(renderKnowledgeMap, 40);
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "dark";
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("mindmate_theme", next);
  $("themeLabel").textContent = next === "dark" ? "Graph Light" : "Matiks Dark";
  renderMiniGraph();
  if ($("tab-graph").style.display !== "none") renderKnowledgeMap();
}

async function changeLanguage(lang) {
  state.user.language = lang;
  if (state.backendOnline && state.authenticated) {
    await api("preferences", { language: lang }, "PATCH");
  } else {
    saveLocalFallback();
  }
  notify(`AI & Study Language set to ${lang}.`);
}

async function toggleCalmMode() {
  state.user.calm_mode = !state.user.calm_mode;
  applyCalmModeUI();
  if (state.backendOnline && state.authenticated) {
    try { await api("preferences", { calm_mode: state.user.calm_mode }, "PATCH"); } catch (_) {}
  } else {
    saveLocalFallback();
  }
  renderLeaderboard();
  notify(state.user.calm_mode ? "Calm Mode on — rankings hidden." : "Calm Mode off — leaderboard visible.");
}

function applyCalmModeUI() {
  document.body.classList.toggle("calm-mode", Boolean(state.user.calm_mode));
  const btn = $("calmBtn");
  btn.classList.toggle("on", Boolean(state.user.calm_mode));
  btn.setAttribute("aria-pressed", state.user.calm_mode ? "true" : "false");
}

const COMMANDS = [
  { label: "Studio Home & Weak-Spot Radar", hint: "Overview", run: () => showPage("home") },
  { label: "Knowledge Map (vis-network)", hint: "Closed loop", run: () => openStudyTab("graph") },
  { label: "SM-2 Spaced Repetition Deck", hint: "Flashcards", run: () => openStudyTab("cards") },
  { label: "Explain It Back (Feynman + Mic)", hint: "Voice & text", run: () => openStudyTab("feynman") },
  { label: "Study Circles (Live Socket.IO)", hint: "Collaborative", run: () => showPage("rooms") },
  { label: "Adaptive Timed Exam", hint: "Assessment", run: () => showPage("arena") },
  { label: "Peer Mentoring & Jitsi Booking", hint: "Tutors", run: () => showPage("tutors") },
  { label: "My Progress & 12-Week Heatmap", hint: "Analytics", run: () => showPage("progress") },
  { label: "Toggle Calm Mode", hint: "Anti-burnout", run: () => toggleCalmMode() }
];

function openCmdPalette() {
  $("cmdSearch").value = "";
  renderCmdList();
  $("cmdDialog").showModal();
  $("cmdSearch").focus();
}

function renderCmdList() {
  const q = $("cmdSearch").value.trim().toLowerCase();
  const list = COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
  window._filteredCmds = list;
  $("cmdList").innerHTML = list.map((c, idx) =>
    `<button type="button" class="quizopt" style="margin:0;justify-content:space-between" onclick="runCmd(${idx})">
      <span>${escapeHTML(c.label)}</span><span class="tiny">${escapeHTML(c.hint)}</span>
    </button>`
  ).join("") || `<div class="tiny">No matching commands.</div>`;
}

function runCmd(idx) {
  $("cmdDialog").close();
  window._filteredCmds?.[idx]?.run();
}

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    openCmdPalette();
  }
  const activeStudy = $("study").classList.contains("active") && $("tab-cards").style.display !== "none";
  if (activeStudy && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
    if (e.code === "Space") { e.preventDefault(); flipCard(); }
    if (e.key === "ArrowRight") nextCard();
    if (e.key === "ArrowLeft") prevCard();
    if (e.key === "1") rateCard("again");
    if (e.key === "2") rateCard("hard");
    if (e.key === "3") rateCard("good");
    if (e.key === "4") rateCard("easy");
  }
});

/* ---------- Focus Pomodoro Timer ---------- */
function renderFocusClock() {
  const m = Math.floor(state.focus.remainingSec / 60);
  const s = state.focus.remainingSec % 60;
  $("focusDisplay").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  $("focusPill").classList.toggle("running", state.focus.running);
  $("focusToggleBtn").textContent = state.focus.running ? "Pause" : "Focus";
}

function toggleFocusTimer() {
  if (state.focus.running) {
    clearInterval(state.focus.timerId);
    state.focus.running = false;
    renderFocusClock();
    return;
  }
  state.focus.running = true;
  renderFocusClock();
  state.focus.timerId = setInterval(() => {
    state.focus.remainingSec--;
    renderFocusClock();
    if (state.focus.remainingSec <= 0) {
      clearInterval(state.focus.timerId);
      state.focus.running = false;
      state.focus.remainingSec = state.focus.totalSec;
      renderFocusClock();
      commitFocusMinutes(25, "25m Pomodoro Focus");
    }
  }, 1000);
}

function logFocusEarly() {
  const elapsedMin = Math.max(5, Math.round((state.focus.totalSec - state.focus.remainingSec) / 60));
  clearInterval(state.focus.timerId);
  state.focus.running = false;
  state.focus.remainingSec = state.focus.totalSec;
  renderFocusClock();
  commitFocusMinutes(elapsedMin, "Focus Sprint");
}

async function commitFocusMinutes(minutes, label) {
  if (state.backendOnline && state.authenticated) {
    await api("focus", { minutes, label, room_id: state.activeRoomId });
    await loadStatsAndDashboard();
    notify(`Logged ${minutes} focus min into your streak & heatmap.`);
    return;
  }
  state.user.focus_minutes += minutes;
  saveLocalFallback();
  renderUserHeader();
  notify(`Logged ${minutes} focus min.`);
}

/* ---------- Dedicated Sign In / Sign Up System ---------- */
function switchAuthTab(mode) {
  const isIn = mode === "signin";
  $("authTabIn").classList.toggle("active", isIn);
  $("authTabUp").classList.toggle("active", !isIn);
  $("signInForm").style.display = isIn ? "block" : "none";
  $("signUpForm").style.display = isIn ? "none" : "block";
  if ($("forgotForm")) $("forgotForm").style.display = "none";
  setAuthError("");
}

function toggleForgotForm(show) {
  setAuthError("");
  $("signInForm").style.display = show ? "none" : "block";
  $("signUpForm").style.display = "none";
  $("forgotForm").style.display = show ? "block" : "none";
  if (show && $("loginEmail").value) $("forgotEmail").value = $("loginEmail").value;
}

async function requestResetCode() {
  setAuthError("");
  const email = $("forgotEmail").value.trim().toLowerCase();
  if (!email) return setAuthError("Enter your account email first.");
  if (!state.backendOnline) return setAuthError("Password reset requires the Flask server.");
  try {
    const res = await api("auth/forgot", { email });
    const banner = $("devCodeBanner");
    banner.style.display = "block";
    banner.innerHTML = res.dev_reset_code
      ? `<b>Dev Mode Code:</b> <span class="mono" style="color:var(--amber)">${escapeHTML(res.dev_reset_code)}</span> (expires in 15m)`
      : escapeHTML(res.message || "Reset code sent.");
    if (res.dev_reset_code) $("resetCodeInput").value = res.dev_reset_code;
  } catch (err) {
    setAuthError(err.message);
  }
}

async function submitPasswordReset() {
  setAuthError("");
  const email = $("forgotEmail").value.trim().toLowerCase();
  const code = $("resetCodeInput").value.trim();
  const new_password = $("resetNewPass").value;
  if (!email || !code || new_password.length < 8) {
    return setAuthError("Enter email, 6-char reset code, and 8+ character password.");
  }
  try {
    await api("auth/reset", { email, code, new_password });
    toggleForgotForm(false);
    $("loginEmail").value = email;
    notify("Password reset! Sign in with your new password.");
  } catch (err) {
    setAuthError(err.message);
  }
}

function setAuthError(msg) {
  const box = $("authError");
  if (!box) return;
  if (!msg) { box.style.display = "none"; box.textContent = ""; return; }
  box.textContent = msg;
  box.style.display = "block";
}

function togglePwVis(inputId, btn) {
  const inp = $(inputId);
  if (!inp) return;
  const show = inp.type === "password";
  inp.type = show ? "text" : "password";
  btn.textContent = show ? "Hide" : "Show";
}

function updatePwStrength(pw) {
  let score = 0;
  if (pw.length >= 8) score++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const widths = ["0%", "28%", "54%", "78%", "100%"];
  const colors = ["#6e6e78", "#f26b7a", "#9b8afb", "#a3f751", "#a3f751"];
  const labels = ["Use 8+ chars with letters & numbers", "Weak — add numbers or symbols", "Fair — add uppercase or symbol", "Strong password", "Very strong password"];
  $("pwStrengthBar").style.width = widths[score];
  $("pwStrengthBar").style.background = colors[score];
  $("pwStrengthText").textContent = labels[score];
}

function showAuthGate(tab = "signin", errMsg = "") {
  $("authGate").style.display = "grid";
  $("appShell").style.display = "none";
  switchAuthTab(tab);
  if (errMsg) setAuthError(errMsg);
  const remembered = localStorage.getItem("mindmate_remembered_email");
  if (remembered && !$("loginEmail").value) $("loginEmail").value = remembered;
  $("authModeHint").textContent = state.backendOnline
    ? "Secured with PBKDF2 password hashes, HTTP-only cookies & CSRF protection."
    : "Offline standalone mode — accounts are stored locally in your browser.";
}

function showAppShell() {
  $("authGate").style.display = "none";
  $("appShell").style.display = "grid";
}

function _localAccounts() {
  try { return JSON.parse(localStorage.getItem("mindmate_local_accounts") || "{}"); } catch (_) { return {}; }
}

function renderOfflineWorkspace() {
  showAppShell();
  renderUserHeader();
  renderLocalStatsFallback();
  renderStudySetsUI();
  renderRooms();
  renderLeaderboard();
  renderTutors();
  renderBookings();
  loadReviewForecast();
}

async function submitSignIn() {
  setAuthError("");
  const email = $("loginEmail").value.trim().toLowerCase();
  const password = $("loginPass").value;
  if (!email || !password) return setAuthError("Please enter both email and password.");
  if ($("rememberEmail").checked) localStorage.setItem("mindmate_remembered_email", email);
  else localStorage.removeItem("mindmate_remembered_email");

  if (!state.backendOnline) {
    const accounts = _localAccounts();
    const acc = accounts[email];
    if (!acc || acc.password !== password) return setAuthError("Invalid email or password.");
    state.user = { ...state.user, name: acc.name, email, role_title: acc.role_title, language: acc.language, is_admin: false };
    state.authenticated = true;
    localStorage.setItem("mindmate_local_session", email);
    renderOfflineWorkspace();
    notify(`Welcome back, ${acc.name}!`);
    return;
  }

  try {
    await api("login", { email, password });
    $("loginPass").value = "";
    await bootstrapSession();
    notify("Signed in successfully.");
  } catch (err) {
    setAuthError(err.message || "Sign in failed.");
  }
}

async function submitSignUp() {
  setAuthError("");
  const name = $("regName").value.trim();
  const email = $("regEmail").value.trim().toLowerCase();
  const role_title = $("regRole").value.trim() || "Curious Learner";
  const language = $("regLang").value;
  const password = $("regPass").value;
  const confirm = $("regPassConfirm").value;

  if (name.length < 2) return setAuthError("Please enter your full name (2+ characters).");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setAuthError("Please enter a valid email address.");
  if (password.length < 8) return setAuthError("Password must be at least 8 characters.");
  if (password !== confirm) return setAuthError("Passwords do not match.");

  if (!state.backendOnline) {
    const accounts = _localAccounts();
    if (accounts[email]) return setAuthError("An account with this email already exists.");
    accounts[email] = { name, email, role_title, language, password };
    localStorage.setItem("mindmate_local_accounts", JSON.stringify(accounts));
    localStorage.setItem("mindmate_local_session", email);
    state.user = { ...state.user, name, email, role_title, language, is_admin: false };
    state.authenticated = true;
    renderOfflineWorkspace();
    notify(`Account created! Welcome, ${name}.`);
    return;
  }

  try {
    await api("register", { name, email, role_title, language, password });
    $("regPass").value = "";
    $("regPassConfirm").value = "";
    await bootstrapSession();
    notify(`Welcome to MindMate, ${name}!`);
  } catch (err) {
    setAuthError(err.message || "Could not create account.");
  }
}

async function loginDemo(role = "student") {
  setAuthError("");
  if (!state.backendOnline) {
    if (role === "admin") {
      state.user = { ...state.user, id: 5, name: "Dr. Debashis Roy", email: "debashis.roy@mindmate.edu", role_title: "Faculty Coordinator · MCA Dept", is_admin: true };
    } else {
      state.user = { ...state.user, id: 1, name: "Aarav Chatterjee", email: "aarav.chatterjee@mindmate.edu", role_title: "MCA Sem 3 · Techno India Univ", is_admin: false };
    }
    state.authenticated = true;
    renderOfflineWorkspace();
    notify(role === "admin" ? "Signed in as Dr. Debashis Roy (Faculty Admin)." : "Signed in as Aarav Chatterjee.");
    return;
  }
  await api("demo-login", { role });
  await bootstrapSession();
  notify(role === "admin" ? "Signed in as Dr. Debashis Roy (Faculty Admin)." : "Signed in as Aarav Chatterjee.");
}

async function logoutUser() {
  if ($("accountDialog").open) $("accountDialog").close();
  if (state.socket) {
    try { state.socket.disconnect(); } catch (_) {}
    state.socket = null;
  }
  if (state.backendOnline) {
    await api("logout", {});
  } else {
    localStorage.removeItem("mindmate_local_session");
  }
  state.authenticated = false;
  showAuthGate("signin");
  notify("Signed out safely.");
}

function openAccountModal() {
  $("accAvatar").textContent = initials(state.user.name);
  $("accEmail").textContent = state.user.email || "";
  $("accBadge").textContent = state.user.is_admin ? "Administrator Account" : "Student Account";
  $("accNameInput").value = state.user.name || "";
  $("accRoleInput").value = state.user.role_title || "";
  $("curPwInput").value = "";
  $("newPwInput").value = "";
  $("accountDialog").showModal();
}

async function saveProfileDetails() {
  const name = $("accNameInput").value.trim();
  const role_title = $("accRoleInput").value.trim();
  if (name.length < 2) return notify("Name must be at least 2 characters.");
  if (state.backendOnline && state.authenticated) {
    state.user = await api("preferences", { name, role_title }, "PATCH");
  } else {
    state.user.name = name;
    state.user.role_title = role_title;
    saveLocalFallback();
  }
  renderUserHeader();
  $("accountDialog").close();
  notify("Profile updated.");
}

async function submitPasswordChange() {
  const current_password = $("curPwInput").value;
  const new_password = $("newPwInput").value;
  if (!current_password || new_password.length < 8) {
    return notify("Enter current password and a new 8+ character password.");
  }
  if (!state.backendOnline) return notify("Password change requires Flask server.");
  await api("auth/password", { current_password, new_password });
  $("curPwInput").value = "";
  $("newPwInput").value = "";
  notify("Password updated successfully.");
}

function renderUserHeader() {
  const now = new Date();
  const h = now.getHours();
  $("todayDate").textContent = now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }).toUpperCase() + " · CLOSED-LOOP STUDIO";
  const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  $("greeting").textContent = `${greet}, ${state.user.name.split(" ")[0]}`;
  $("userName").textContent = state.user.name;
  $("userRole").textContent = state.user.role_title || "Curious Explorer";
  $("userAvatar").textContent = initials(state.user.name);
  $("langSelect").value = state.user.language || "English";
  $("navAdminBtn").style.display = state.user.is_admin ? "flex" : "none";
  applyCalmModeUI();
}

async function loadStatsAndDashboard() {
  if (state.backendOnline && state.authenticated) {
    const st = await api("stats");
    state.stats = st;
    state.user = st.user;
    renderUserHeader();
    renderStatsWidgets(st);
  } else {
    renderUserHeader();
    renderLocalStatsFallback();
  }
}

function renderStatsWidgets(st) {
  $("statStreak").textContent = `${st.streak} days`;
  $("statRank").textContent = `#${st.global_rank}`;
  $("statExamPoints").textContent = `${st.exam_points} exam points`;
  $("statDueCount").textContent = `${st.flashcards_due} / ${st.flashcards_total}`;
  $("statCardCap").textContent = `Card XP today: ${st.flashcard_xp_today} / ${st.flashcard_xp_cap}`;
  $("statAccuracy").textContent = st.sessions_completed ? `${st.accuracy}%` : "—";
  $("statFocusTotal").textContent = `${st.user.focus_minutes || 0} focus min`;

  const banner = $("onboardingBanner");
  if (banner) banner.style.display = (st.upcoming_revision || []).length === 0 ? "block" : "none";

  updateNotifBadge(st.unread_notifications || 0);
  renderWeakSpotRadar(st.weak_spots || []);

  // Upcoming revision
  $("homeDueBox").innerHTML = (st.upcoming_revision || []).length
    ? st.upcoming_revision.slice(0, 4).map((r) => `
        <div class="task">
          <div>
            <b>${escapeHTML(r.title)}</b>
            <div class="tiny">${escapeHTML(r.subject)} · ${r.due_count} due / ${r.total_cards} cards</div>
          </div>
          <button type="button" class="btn small" onclick="selectStudySet(${r.set_id});openStudyTab('cards')">Review →</button>
        </div>
      `).join("")
    : `<div class="empty-state">Create a study set to schedule spaced repetition.</div>`;

  // Daily mission
  const dm = st.daily_mission || { title: "Review due cards", action: "study", reward: "+20 XP" };
  $("missionReward").textContent = dm.reward || "Daily Goal";
  $("dailyMissionBox").innerHTML = `
    <b>${escapeHTML(dm.title)}</b>
    <p class="tiny" style="margin:8px 0 12px">Completing this closes today's weak-spot loop without grinding.</p>
    <button type="button" class="btn small" onclick="${dm.action === "explain" ? "openStudyTab('feynman')" : `showPage('${escapeHTML(dm.action)}')`}">Launch Mission →</button>
  `;

  // Recent exam checks
  $("homeRecentBox").innerHTML = (st.recent_attempts || []).length
    ? st.recent_attempts.slice(0, 3).map((a) => `
        <div class="task">
          <div><b>${escapeHTML(a.subject)}</b><div class="tiny">${escapeHTML(a.mode)} · ${escapeHTML(a.taken_on)} · ${a.tab_switches || 0} tab switches</div></div>
          <span class="pill sage">${a.score} / ${a.total}</span>
        </div>
      `).join("")
    : `<div class="empty-state">Complete an adaptive exam to see server-scored results.</div>`;

  // My Progress page
  $("pSessions").textContent = String(st.sessions_completed || 0);
  $("pAccuracy").textContent = st.sessions_completed ? `${st.accuracy}%` : "—";
  $("pHelpful").textContent = String(st.user.helpful_count || 0);
  $("pFeynman").textContent = String(st.feynman_count || 0);

  const cols = [];
  for (let c = 0; c < 12; c++) {
    const slice = (st.heatmap || []).slice(c * 7, c * 7 + 7);
    cols.push(`<div class="heat-col">${slice.map((cell) =>
      `<div class="heat-cell ${cell.intensity ? "l" + cell.intensity : ""}" title="${cell.date}: ${cell.minutes} min"></div>`
    ).join("")}</div>`);
  }
  $("heatmapGrid").innerHTML = cols.join("");

  $("subjectMasteryBox").innerHTML = (st.subject_mastery || []).length
    ? st.subject_mastery.map((m) => `
        <div class="task" style="border:0;padding-bottom:2px"><span>${escapeHTML(m.subject)}</span><b>${m.percent}%</b></div>
        <div class="progress"><i style="width:${m.percent}%"></i></div>
      `).join("")
    : `<div class="empty-state">Study sets and exams populate subject mastery automatically.</div>`;

  $("achievementsBox").innerHTML = (st.achievements || []).map((a) => `
    <div class="task">
      <div><b>${escapeHTML(a.title)}</b><div class="tiny">${escapeHTML(a.description)}</div></div>
      <span class="pill ${a.unlocked ? "sage" : ""}">${a.unlocked ? "Unlocked" : escapeHTML(a.rule_hint || "Locked")}</span>
    </div>
  `).join("");

  const conqBox = $("conqueredBox");
  if (conqBox) {
    const conquered = st.conquered_spots || [];
    conqBox.innerHTML = conquered.length
      ? conquered.map((c) => `<span class="pill sage">✓ ${escapeHTML(c.name)} (${Math.round(c.mastery_score)}%)</span>`).join("")
      : `<span class="tiny">Clear any weak spot to ≥ 75% mastery via cards, Explain Back, and exams to archive it here.</span>`;
  }
}

async function quickStartStarter(key) {
  const s = SAMPLES[key];
  if (!s) return;
  if (state.backendOnline && state.authenticated) {
    const created = await api("study-sets", { notes: s.notes, subject: s.subject, title: s.title, language: state.user.language });
    state.studySets.unshift(created);
    state.activeSetId = created.id;
    renderStudySetsUI();
    await loadStatsAndDashboard();
    notify(`Loaded ${s.title} starter set!`);
  } else {
    loadSampleNotes(key);
    generateStudySet();
  }
}

function renderLocalStatsFallback() {
  const allCards = state.studySets.flatMap((s) => s.cards);
  const weak = state.studySets.flatMap((s) => s.concepts.map((c) => ({
    concept_id: c.id, set_id: s.id, name: c.name, summary: c.summary, mastery_score: c.mastery_score, subject: s.subject,
    recommended_room: state.rooms[0], recommended_tutor: state.tutors[0]
  }))).sort((a, b) => a.mastery_score - b.mastery_score).slice(0, 3);
  renderStatsWidgets({
    user: state.user, streak: state.user.streak_days || 3, global_rank: 3, exam_points: 3,
    flashcards_total: allCards.length, flashcards_due: allCards.filter((c) => !c.mastered).length,
    flashcard_xp_today: 0, flashcard_xp_cap: 100, accuracy: 80, sessions_completed: 1, feynman_count: 0,
    weak_spots: weak, upcoming_revision: state.studySets.map((s) => ({ set_id: s.id, title: s.title, subject: s.subject, due_count: s.cards.length, total_cards: s.cards.length })),
    daily_mission: { title: "Review weak spot concepts", action: "study", reward: "+20 XP" },
    recent_attempts: [], heatmap: Array.from({ length: 84 }, (_, i) => ({ date: `Day ${i}`, intensity: i > 79 ? 2 : 0, minutes: i > 79 ? 25 : 0 })),
    subject_mastery: [{ subject: "Computer Science", percent: 55 }], achievements: [{ title: "Century Deck", description: "100+ flashcards", rule_hint: "100+ cards", unlocked: false }]
  });
}

/* ---------- Hero Closed-Loop: Weak-Spot Radar (4-Step Tracker) ---------- */
function renderWeakSpotRadar(spots) {
  const box = $("weakRadar");
  if (!spots.length) {
    box.innerHTML = `<div class="card-subtle" style="grid-column:1/-1">Create a study set or take an adaptive exam to activate your Weak-Spot Radar.</div>`;
    return;
  }
  box.innerHTML = spots.map((w) => {
    const pct = Math.round(w.mastery_score || 0);
    const pillClass = pct < 45 ? "rose" : pct < 75 ? "amber" : "sage";
    const roomId = w.recommended_room?.id || "";
    const tutorSubject = w.subject || w.name;
    const ls = w.loop_steps || {};
    return `
      <div class="weak-card">
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <b style="font-size:15px">${escapeHTML(w.name)}</b>
            <span class="pill ${pillClass}">${pct}% mastery</span>
          </div>
          <div class="tiny" style="margin-top:4px">${escapeHTML(w.subject)} · ${escapeHTML((w.summary || "").slice(0, 72))}…</div>
        </div>
        <div class="loop-steps" title="4-Step Closed-Loop Progress">
          <div class="loop-step ${ls.cards_done ? "done" : ""}">${ls.cards_done ? "✓" : "1."} Cards</div>
          <div class="loop-step ${ls.explained_done ? "done" : ""}">${ls.explained_done ? "✓" : "2."} Explain</div>
          <div class="loop-step ${ls.circle_done ? "done" : ""}">${ls.circle_done ? "✓" : "3."} Circle</div>
          <div class="loop-step ${ls.retested_done ? "done" : ""}">${ls.retested_done ? "✓" : "4."} Clear</div>
        </div>
        <div class="weak-actions">
          <button type="button" class="btn ghost small" onclick="goConceptCards(${w.set_id}, '${escapeHTML(w.name)}')">Cards</button>
          <button type="button" class="btn ghost small" onclick="goConceptExplain(${w.set_id}, ${w.concept_id}, '${escapeHTML(w.name)}')">Explain</button>
          ${roomId ? `<button type="button" class="btn ghost small" onclick="goConceptRoom(${roomId})">Circle</button>` : ""}
          <button type="button" class="btn small" onclick="goConceptTutor('${escapeHTML(tutorSubject)}')">Tutor</button>
        </div>
      </div>
    `;
  }).join("");
}

function goConceptCards(setId, conceptName) {
  state.activeSetId = setId;
  state.cardConceptFilter = conceptName;
  state.cardIndex = 0;
  openStudyTab("cards");
  renderStudySetsUI();
}

function goConceptExplain(setId, conceptId, conceptName) {
  state.activeSetId = setId;
  openStudyTab("feynman");
  renderStudySetsUI();
  const sel = $("feynmanConceptSelect");
  const match = [...sel.options].find((o) => o.textContent.toLowerCase() === conceptName.toLowerCase() || o.dataset.conceptId == conceptId);
  if (match) sel.value = match.value;
}

function goConceptRoom(roomId) {
  showPage("rooms");
  joinAndLoadRoom(roomId, false);
}

function goConceptTutor(topic) {
  showPage("tutors");
  $("tutorSearch").value = topic;
  renderTutors();
}

function clearCardConceptFilter() {
  state.cardConceptFilter = null;
  state.cardIndex = 0;
  renderCurrentCard();
}

/* ---------- Study Lab, SM-2, Forecast, Offline Queue ---------- */
$("browseFileBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (e) => handleSelectedFile(e.target.files[0]));
const dropZone = $("dropZone");
dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
dropZone.addEventListener("drop", (e) => { e.preventDefault(); dropZone.classList.remove("dragover"); if (e.dataTransfer.files[0]) handleSelectedFile(e.dataTransfer.files[0]); });

async function handleSelectedFile(file) {
  if (!file) return;
  $("fileName").textContent = `Selected: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  if (/\.(txt|md|csv)$/i.test(file.name)) {
    const r = new FileReader();
    r.onload = () => { $("notes").value = r.result; notify("Loaded text file."); };
    r.readAsText(file);
    return;
  }
  if (state.backendOnline && state.authenticated) {
    const form = new FormData();
    form.append("file", file);
    const res = await api("extract", form);
    $("notes").value = res.text;
    notify(`Extracted notes via ${res.kind}.`);
  } else {
    notify("PDF/DOCX/Image OCR runs via Flask server.");
  }
}

function loadSampleNotes(key) {
  const s = SAMPLES[key];
  $("subjectSelect").value = s.subject;
  $("setTitleInput").value = s.title;
  $("notes").value = s.notes;
}

async function loadStudySets() {
  if (state.backendOnline && state.authenticated) {
    const res = await api("study-sets");
    state.studySets = res.sets || [];
    try { localStorage.setItem("mindmate_cached_sets", JSON.stringify(state.studySets)); } catch (_) {}
  }
  if (!state.activeSetId || !state.studySets.some((s) => s.id === state.activeSetId)) {
    state.activeSetId = state.studySets[0]?.id || null;
  }
  renderStudySetsUI();
}

function activeSet() {
  return state.studySets.find((s) => s.id === state.activeSetId) || state.studySets[0] || null;
}

async function generateStudySet() {
  const notes = $("notes").value.trim();
  if (!notes) return notify("Add or paste some notes first.");
  const subject = $("subjectSelect").value;
  const title = $("setTitleInput").value.trim();

  if (state.backendOnline && state.authenticated) {
    const created = await api("study-sets", { notes, subject, title, language: state.user.language });
    state.studySets.unshift(created);
    state.activeSetId = created.id;
    state.cardIndex = 0;
    state.cardConceptFilter = null;
    renderStudySetsUI();
    await loadStatsAndDashboard();
    notify(`Synthesized ${created.concepts.length} concepts & ${created.cards.length} cards.`);
    return;
  }
  const created = localBuildSet(notes, subject, title);
  state.studySets.unshift(created);
  state.activeSetId = created.id;
  saveLocalFallback();
  renderStudySetsUI();
  notify(`Synthesized ${created.concepts.length} concepts.`);
}

function selectStudySet(id) {
  state.activeSetId = id;
  state.cardIndex = 0;
  state.cardConceptFilter = null;
  state.graph.selectedId = null;
  $("feynmanResult").innerHTML = "";
  $("graphNodeInspector").innerHTML = `<span class="tiny">Click any concept node in the Knowledge Map to launch closed-loop actions.</span>`;
  renderStudySetsUI();
}

function renderStudySetsUI() {
  const strip = $("deckStrip");
  strip.innerHTML = state.studySets.map((s) =>
    `<button type="button" class="deck-chip ${s.id === activeSet()?.id ? "active" : ""}" onclick="selectStudySet(${s.id})">
      ${escapeHTML(s.title)} <span class="tiny">(${s.cards.length})</span>
    </button>`
  ).join("") || `<span class="tiny">No study sets yet.</span>`;

  const set = activeSet();
  if (!set) return;
  $("deckTitle").textContent = set.title;
  $("deckSubjectBadge").textContent = (set.subject || "General").toUpperCase();
  renderCurrentCard();
  renderSummaryTab(set);
  renderFeynmanOptions(set);
  renderMiniGraph();
  if ($("tab-graph").style.display !== "none") renderKnowledgeMap();
}

function filteredCards() {
  const set = activeSet();
  if (!set) return [];
  if (!state.cardConceptFilter) return set.cards;
  const match = set.cards.filter((c) => (c.concept || "").toLowerCase() === state.cardConceptFilter.toLowerCase());
  return match.length ? match : set.cards;
}

function renderCurrentCard() {
  const cards = filteredCards();
  const bar = $("conceptFilterBar");
  if (state.cardConceptFilter) {
    bar.style.display = "flex";
    $("conceptFilterLabel").textContent = `Focused on weak concept: ${state.cardConceptFilter}`;
  } else {
    bar.style.display = "none";
  }
  if (!cards.length) {
    $("front").textContent = "No cards in this set.";
    return;
  }
  if (state.cardIndex >= cards.length) state.cardIndex = 0;
  const c = cards[state.cardIndex];
  $("flash").classList.remove("flipped");
  $("cardTypeBadge").textContent = `${(c.card_type || "concept").toUpperCase()} · ${c.mastered ? "MASTERED (≥21d)" : "LEARNING"}`;
  $("front").textContent = c.question;
  $("cardConceptBack").textContent = c.concept || "ANSWER";
  $("back").textContent = c.answer;
  $("cardNum").textContent = String(state.cardIndex + 1);
  $("totalCards").textContent = String(cards.length);
  $("cardScheduleMeta").textContent = c.interval_days ? `Interval: ${c.interval_days}d · Ease ${c.ease || 2.5} · Due ${c.due_on}` : "Due today";
  $("deckMeta").textContent = `${cards.length} cards · ${cards.filter((x) => x.mastered).length} mastered (≥21d)`;
}

function flipCard() { if (filteredCards().length) $("flash").classList.toggle("flipped"); }
function nextCard() { const n = filteredCards().length; if (n) { state.cardIndex = (state.cardIndex + 1) % n; renderCurrentCard(); } }
function prevCard() { const n = filteredCards().length; if (n) { state.cardIndex = (state.cardIndex - 1 + n) % n; renderCurrentCard(); } }
function shuffleDeck() {
  const set = activeSet();
  if (!set || set.cards.length < 2) return;
  set.cards.sort(() => Math.random() - 0.5);
  state.cardIndex = 0;
  renderCurrentCard();
}

/* ---------- Flashcard & Study Set CRUD + Print Cheat-Sheet ---------- */
let _crudMode = "add";
let _crudCardId = null;

function openCardModal(mode) {
  const set = activeSet();
  if (!set) return notify("Create or select a study set first.");
  _crudMode = mode;
  if (mode === "edit") {
    const cards = filteredCards();
    const card = cards[state.cardIndex];
    if (!card) return notify("No card selected.");
    _crudCardId = card.id;
    $("cardCrudTitle").textContent = "Edit Flashcard";
    $("crudCardConcept").value = card.concept || "";
    $("crudCardQuestion").value = card.question || "";
    $("crudCardAnswer").value = card.answer || "";
  } else {
    _crudCardId = null;
    $("cardCrudTitle").textContent = "Add Flashcard";
    $("crudCardConcept").value = state.cardConceptFilter || set.subject || "";
    $("crudCardQuestion").value = "";
    $("crudCardAnswer").value = "";
  }
  $("cardCrudDialog").showModal();
}

async function submitCardCrud() {
  const set = activeSet();
  if (!set) return;
  const concept = $("crudCardConcept").value.trim() || set.subject || "General";
  const question = $("crudCardQuestion").value.trim();
  const answer = $("crudCardAnswer").value.trim();
  if (!question || !answer) return notify("Both question and answer are required.");

  if (state.backendOnline && state.authenticated) {
    if (_crudMode === "edit" && _crudCardId) {
      const updated = await api(`cards/${_crudCardId}`, { concept, question, answer }, "PATCH");
      const idx = set.cards.findIndex((c) => c.id === _crudCardId);
      if (idx >= 0) set.cards[idx] = updated;
    } else {
      const created = await api(`study-sets/${set.id}/cards`, { concept, question, answer });
      set.cards.push(created);
      state.cardIndex = set.cards.length - 1;
    }
    $("cardCrudDialog").close();
    renderStudySetsUI();
    await loadStatsAndDashboard();
    notify(_crudMode === "edit" ? "Flashcard updated." : "Flashcard added.");
    return;
  }

  if (_crudMode === "edit") {
    const c = filteredCards()[state.cardIndex];
    if (c) Object.assign(c, { concept, question, answer });
  } else {
    set.cards.push({ id: Date.now(), concept, question, answer, card_type: "concept", mastered: 0, reps: 0, interval_days: 0 });
    state.cardIndex = set.cards.length - 1;
  }
  saveLocalFallback();
  $("cardCrudDialog").close();
  renderStudySetsUI();
}

async function deleteCurrentCard() {
  const set = activeSet();
  const cards = filteredCards();
  const card = cards[state.cardIndex];
  if (!set || !card) return;
  if (state.backendOnline && state.authenticated) {
    await api(`cards/${card.id}`, {}, "DELETE");
  }
  set.cards = set.cards.filter((c) => c.id !== card.id);
  state.cardIndex = 0;
  if (!state.backendOnline) saveLocalFallback();
  renderStudySetsUI();
  if (state.backendOnline && state.authenticated) await loadStatsAndDashboard();
  notify("Flashcard deleted.");
}

async function deleteActiveStudySet() {
  const set = activeSet();
  if (!set) return;
  if (state.backendOnline && state.authenticated) {
    await api(`study-sets/${set.id}`, {}, "DELETE");
  }
  state.studySets = state.studySets.filter((s) => s.id !== set.id);
  state.activeSetId = state.studySets[0]?.id || null;
  state.cardIndex = 0;
  if (!state.backendOnline) saveLocalFallback();
  renderStudySetsUI();
  if (state.backendOnline && state.authenticated) await loadStatsAndDashboard();
  notify(`Deleted study set "${set.title}".`);
}

function printCheatSheet() {
  const set = activeSet();
  if (!set) return notify("Select a study set first.");
  const takeaways = (set.summary?.takeaways || []).map((t) => `<li>${escapeHTML(t)}</li>`).join("");
  const qas = set.cards.map((c, idx) => `
    <div class="print-qa">
      <div><strong>Q${idx + 1} [${escapeHTML(c.concept)}]:</strong> ${escapeHTML(c.question)}</div>
      <div style="margin-top:4px;color:#333"><strong>A:</strong> ${escapeHTML(c.answer)}</div>
    </div>
  `).join("");
  $("printSheet").innerHTML = `
    <h1>MindMate Study Sheet — ${escapeHTML(set.title)}</h1>
    <div style="color:#555;margin-bottom:12px">Subject: ${escapeHTML(set.subject)} · ${set.cards.length} Cards</div>
    ${takeaways ? `<h3>Key Takeaways</h3><ul>${takeaways}</ul>` : ""}
    <h3>Active Recall Cards</h3>
    ${qas}
  `;
  window.print();
}

async function rateCard(grade) {
  const cards = filteredCards();
  const card = cards[state.cardIndex];
  if (!card) return;

  if (!navigator.onLine && state.backendOnline) {
    const q = JSON.parse(localStorage.getItem("mindmate_offline_reviews") || "[]");
    q.push({ card_id: card.id, grade });
    localStorage.setItem("mindmate_offline_reviews", JSON.stringify(q));
    $("offlineBadge").style.display = "inline-flex";
    notify(`Offline: queued "${grade}" review for ${card.concept}.`);
    nextCard();
    return;
  }

  if (state.backendOnline && state.authenticated) {
    const res = await api(`cards/${card.id}/review`, { grade });
    Object.assign(card, { reps: res.reps, interval_days: res.interval_days, ease: res.ease, mastered: res.mastered, due_on: res.due_on, last_rating: grade });
    renderCurrentCard();
    loadReviewForecast();
    loadStatsAndDashboard();
    notify(res.xp_gained ? `Mastered (≥21d)! +${res.xp_gained} XP` : `SM-2 scheduled in ${res.interval_days}d (${grade}).`);
    nextCard();
    return;
  }
  card.interval_days = grade === "again" ? 0 : (grade === "easy" ? 21 : 6);
  card.mastered = card.interval_days >= 21 ? 1 : 0;
  saveLocalFallback();
  renderCurrentCard();
  nextCard();
}

async function flushOfflineQueue() {
  const q = JSON.parse(localStorage.getItem("mindmate_offline_reviews") || "[]");
  if (!q.length || !state.backendOnline || !state.authenticated) return;
  for (const item of q) {
    try { await api(`cards/${item.card_id}/review`, { grade: item.grade }); } catch (_) {}
  }
  localStorage.removeItem("mindmate_offline_reviews");
  $("offlineBadge").style.display = "none";
  notify(`Synced ${q.length} offline card reviews!`);
  loadStudySets();
  loadStatsAndDashboard();
}

window.addEventListener("online", () => { $("offlineBadge").style.display = "none"; flushOfflineQueue(); });
window.addEventListener("offline", () => { $("offlineBadge").style.display = "inline-flex"; });

async function loadReviewForecast() {
  if (!state.backendOnline || !state.authenticated) {
    $("forecastBox").innerHTML = [3, 1, 2, 0, 1, 2, 1].map((n, i) => `
      <div class="forecast-col"><span class="tiny">${n}</span><div class="forecast-bar" style="height:${Math.max(6, n * 24)}px"></div><span class="tiny">D+${i}</span></div>
    `).join("");
    return;
  }
  const data = await api("review/today");
  $("forecastMeta").textContent = `${data.due_count} due today · ${data.flashcard_xp_today}/${data.flashcard_xp_cap} XP`;
  const maxVal = Math.max(1, ...data.forecast_7d.map((d) => d.count));
  $("forecastBox").innerHTML = data.forecast_7d.map((d, i) => `
    <div class="forecast-col" title="${d.date}: ${d.count} due">
      <span class="tiny">${d.count}</span>
      <div class="forecast-bar" style="height:${Math.max(6, Math.round((d.count / maxVal) * 70))}px"></div>
      <span class="tiny">${i === 0 ? "Today" : d.date.slice(5)}</span>
    </div>
  `).join("");
}

/* ---------- Summary & Explain It Back (Feynman + Web Speech API) ---------- */
function renderSummaryTab(set) {
  const s = set.summary || {};
  $("summaryBox").innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <strong>Key Takeaways</strong>
      <span class="tiny">${s.word_count || 0} words · ~${s.reading_minutes || 1}m read</span>
    </div>
    <ul style="padding-left:18px;margin:0 0 12px">${(s.takeaways || []).map((t) => `<li style="margin:5px 0">${escapeHTML(t)}</li>`).join("")}</ul>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${(s.key_terms || []).map((t) => `<span class="pill amber">${escapeHTML(t)}</span>`).join("")}</div>
  `;
}

function renderFeynmanOptions(set) {
  const sel = $("feynmanConceptSelect");
  const prev = sel.value;
  const concepts = set.concepts || [];
  sel.innerHTML = concepts.map((c, idx) =>
    `<option value="${idx}" data-concept-id="${c.id}">${escapeHTML(c.name)}</option>`
  ).join("");
  if (prev && Number(prev) < concepts.length) sel.value = prev;
}

function toggleSpeechDictation() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return notify("Browser Web Speech API not supported here — type your explanation.");
  if (state.listening && state.recognition) {
    state.recognition.stop();
    state.listening = false;
    $("micBtn").classList.remove("listening");
    $("micBtn").textContent = "🎙 Speak Answer";
    return;
  }
  const rec = new SpeechRec();
  rec.lang = state.user.language === "Hindi" ? "hi-IN" : (state.user.language === "Bengali" ? "bn-IN" : "en-US");
  rec.interimResults = false;
  rec.onresult = (e) => {
    const transcript = e.results[0][0].transcript;
    $("feynmanInput").value = ($("feynmanInput").value + " " + transcript).trim();
  };
  rec.onend = () => {
    state.listening = false;
    $("micBtn").classList.remove("listening");
    $("micBtn").textContent = "🎙 Speak Answer";
  };
  state.recognition = rec;
  state.listening = true;
  $("micBtn").classList.add("listening");
  $("micBtn").textContent = "⏹ Stop Mic";
  rec.start();
}

async function submitFeynman() {
  const set = activeSet();
  if (!set?.concepts?.length) return notify("Create a study set first.");
  const idx = Number($("feynmanConceptSelect").value || 0);
  const concept = set.concepts[idx] || set.concepts[0];
  const text = $("feynmanInput").value.trim();
  if (text.length < 8) return notify("Write or speak a full sentence first.");

  const res = (state.backendOnline && state.authenticated)
    ? await api("explain", { concept_id: concept.id, concept: concept.name, text })
    : { score: 72, correct_points: ["Clear intuition"], gaps: ["Connect edge cases"], misconceptions: [], follow_up_question: `Give one example of ${concept.name}.`, xp_gained: 15, concept_mastery: 72 };

  $("feynmanResult").innerHTML = `
    <div class="card-subtle" style="display:flex;gap:14px;align-items:flex-start">
      <div class="score-ring">${res.score}%</div>
      <div style="flex:1">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <b>${escapeHTML(res.strength_tag || "Feynman Feedback")}</b>
          <span class="pill sage">+${res.xp_gained || 0} XP · Mastery ${Math.round(res.concept_mastery || res.score)}%</span>
        </div>
        <div class="tiny" style="margin-top:6px"><b>Correct points:</b> ${(res.correct_points || []).map(escapeHTML).join(" · ") || "—"}</div>
        <div class="tiny" style="margin-top:4px"><b>Gaps:</b> ${(res.gaps || []).map(escapeHTML).join(" · ") || "None"}</div>
        ${(res.misconceptions || []).length ? `<div class="tiny" style="color:var(--rose);margin-top:4px"><b>Watch out:</b> ${res.misconceptions.map(escapeHTML).join(" · ")}</div>` : ""}
        <div class="tiny" style="color:var(--amber);margin-top:6px"><b>Follow-up:</b> ${escapeHTML(res.follow_up_question || "")}</div>
      </div>
    </div>
  `;
  if (state.backendOnline && state.authenticated) await loadStatsAndDashboard();
}

/* ---------- Hero Knowledge Map (vis-network CDN + Canvas Fallback) ---------- */
function masteryColor(score) {
  if (score >= 75) return "#a3f751";
  if (score >= 45) return "#9b8afb";
  return "#f26b7a";
}

function inspectMapNode(nodeObj) {
  const set = activeSet();
  const room = state.stats?.weak_spots?.find((w) => w.concept_id === nodeObj.id)?.recommended_room || state.rooms[0];
  const subj = set?.subject || nodeObj.name;
  $("graphNodeInspector").innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div style="flex:1;min-width:220px">
        <b>${escapeHTML(nodeObj.name)}</b>
        <span class="pill ${nodeObj.mastery_score >= 75 ? "sage" : nodeObj.mastery_score >= 45 ? "amber" : "rose"}" style="margin-left:6px">${Math.round(nodeObj.mastery_score)}% mastery</span>
        <div class="tiny" style="margin-top:4px">${escapeHTML(nodeObj.summary || "")}</div>
      </div>
      <div class="weak-actions">
        <button type="button" class="btn small" onclick="goConceptCards(${set.id}, '${escapeHTML(nodeObj.name)}')">Review Cards</button>
        <button type="button" class="btn secondary small" onclick="goConceptExplain(${set.id}, ${nodeObj.id}, '${escapeHTML(nodeObj.name)}')">Explain Back</button>
        <button type="button" class="btn ghost small" onclick="showPage('arena');$('examSubject').value='${escapeHTML(subj)}';startExamSession()">Quick Quiz</button>
        ${room ? `<button type="button" class="btn ghost small" onclick="goConceptRoom(${room.id})">Study Circle</button>` : ""}
        <button type="button" class="btn ghost small" onclick="goConceptTutor('${escapeHTML(subj)}')">Find Tutor</button>
      </div>
    </div>
  `;
}

async function renderKnowledgeMap() {
  const set = activeSet();
  if (!set) return;
  let mapData;
  if (state.backendOnline && state.authenticated) {
    mapData = await api(`map/${set.id}`);
  } else {
    mapData = { set, nodes: set.concepts || [], edges: set.edges || [] };
  }
  state.activeMapData = mapData;
  const nodes = mapData.nodes || [];
  const edges = mapData.edges || [];

  const visDiv = $("visNetworkContainer");
  const canvas = $("conceptGraphCanvas");

  if (typeof vis !== "undefined" && vis.Network) {
    visDiv.style.display = "block";
    canvas.style.display = "none";
    const visNodes = new vis.DataSet(nodes.map((n) => ({
      id: n.id,
      label: n.name,
      color: {
        background: masteryColor(n.mastery_score),
        border: "#1f242d",
        highlight: { background: masteryColor(n.mastery_score), border: "#ffffff" }
      },
      font: { color: getComputedStyle(document.documentElement).getPropertyValue("--text").trim() || "#f3f1eb", face: "Plus Jakarta Sans", size: 13 },
      shape: "dot",
      size: 18
    })));
    const visEdges = new vis.DataSet(edges.map((e) => ({
      from: e.source_concept_id,
      to: e.target_concept_id,
      arrows: "to",
      color: { color: "rgba(157,163,174,0.45)" },
      smooth: true
    })));
    if (state.visNetwork) state.visNetwork.destroy();
    state.visNetwork = new vis.Network(visDiv, { nodes: visNodes, edges: visEdges }, {
      physics: { stabilization: true, barnesHut: { gravitationalConstant: -2400, springLength: 115 } },
      interaction: { hover: true, zoomView: true }
    });
    state.visNetwork.on("click", (params) => {
      if (params.nodes.length) {
        const found = nodes.find((n) => n.id === params.nodes[0]);
        if (found) inspectMapNode(found);
      }
    });
    return;
  }

  // Fallback HTML5 Canvas renderer
  visDiv.style.display = "none";
  canvas.style.display = "block";
  drawFallbackCanvas(canvas, nodes, edges, true);
}

function renderMiniGraph() {
  const set = activeSet();
  const canvas = $("miniGraphCanvas");
  if (!canvas || !set) return;
  $("heroGraphLabel").textContent = `${set.title} · Constellation`;
  drawFallbackCanvas(canvas, (set.concepts || []).slice(0, 5), (set.edges || []).slice(0, 6), false);
}

function drawFallbackCanvas(canvas, rawNodes, rawEdges, interactive) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(240, rect.width || canvas.width);
  const h = Math.max(145, rect.height || canvas.height);
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  if (!rawNodes.length) return;
  const padX = interactive ? 72 : 52;
  const padY = interactive ? 34 : 28;
  const cx = w / 2;
  const cy = (h - 10) / 2;
  const rx = Math.max(40, w / 2 - padX);
  const ry = Math.max(28, (h - 20) / 2 - padY);

  const positioned = rawNodes.map((n, i) => {
    const angle = (i / rawNodes.length) * Math.PI * 2 - Math.PI / 2;
    return { ...n, x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
  });
  const byId = Object.fromEntries(positioned.map((n) => [n.id, n]));
  ctx.strokeStyle = "rgba(157,163,174,0.35)";
  ctx.lineWidth = 1.3;
  rawEdges.forEach((e) => {
    const a = byId[e.source_concept_id];
    const b = byId[e.target_concept_id];
    if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
  });
  const textCol = getComputedStyle(document.documentElement).getPropertyValue("--text").trim() || "#f3f1eb";
  const maxChars = w < 320 ? 11 : 16;
  positioned.forEach((n) => {
    const r = interactive ? 14 : 9;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = masteryColor(n.mastery_score || 0);
    ctx.fill();
    ctx.fillStyle = textCol;
    ctx.font = interactive ? "600 11.5px Plus Jakarta Sans, sans-serif" : "600 10px Plus Jakarta Sans, sans-serif";
    ctx.textAlign = "center";
    const lbl = n.name.length > maxChars ? n.name.slice(0, maxChars - 1) + "…" : n.name;
    ctx.fillText(lbl, Math.max(40, Math.min(w - 40, n.x)), Math.min(h - 7, n.y + r + 13));
  });
  if (interactive) {
    canvas.onclick = (ev) => {
      const r = canvas.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      const hit = positioned.find((n) => Math.hypot(n.x - x, n.y - y) <= 20);
      if (hit) inspectMapNode(hit);
    };
  }
}

/* ---------- Live Focus Study Circles (SocketIO + Fallback Polling) ---------- */
function initSocket() {
  if (!state.backendOnline || typeof io === "undefined" || state.socket) return;
  try {
    state.socket = io({ transports: ["websocket", "polling"] });
    state.socket.on("presence_update", (d) => {
      if (d.room_id === state.activeRoomId) {
        $("presenceBadge").textContent = `${(d.online || []).length || 1} online`;
      }
    });
    state.socket.on("typing_indicator", (d) => {
      if (d.room_id === state.activeRoomId) {
        $("typingIndicator").textContent = `${d.user_name} is typing…`;
        clearTimeout(window._typingTimer);
        window._typingTimer = setTimeout(() => { $("typingIndicator").textContent = ""; }, 2000);
      }
    });
    state.socket.on("new_message", (d) => {
      if (d.room_id === state.activeRoomId) loadRoomMessages(true);
    });
    state.socket.on("poll_update", (d) => {
      if (d.room_id === state.activeRoomId) loadRoomPolls();
    });
    state.socket.on("pomodoro_sync", (d) => {
      if (d.room_id === state.activeRoomId) {
        const room = state.rooms.find((r) => r.id === state.activeRoomId);
        if (room) {
          room.focus_active = d.focus_active ? 1 : 0;
          room.pomodoro_started_at = d.pomodoro_started_at;
          room.pomodoro_duration_sec = d.duration_sec;
          syncRoomPomodoroUI(room);
        }
      }
    });
  } catch (_) {}
}

function emitTyping() {
  if (state.socket && state.activeRoomId) {
    state.socket.emit("typing", { room_id: state.activeRoomId, user_name: state.user.name });
  }
}

async function loadRooms() {
  if (state.backendOnline && state.authenticated) {
    state.rooms = await api("rooms");
    if (!state.activeRoomId || !state.rooms.some((r) => r.id === state.activeRoomId)) state.activeRoomId = state.rooms[0]?.id || null;
  }
  renderRooms();
  if (state.activeRoomId) await joinAndLoadRoom(state.activeRoomId, true);
}

function renderRooms() {
  const q = ($("roomSearch")?.value || "").trim().toLowerCase();
  const filtered = state.rooms.filter((r) => r.name.toLowerCase().includes(q) || (r.topic || "").toLowerCase().includes(q));
  $("roomCountLabel").textContent = `${filtered.length} circles`;
  $("roomList").innerHTML = filtered.map((r) => `
    <div class="room-item ${r.id === state.activeRoomId ? "current" : ""}">
      <div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <b>${escapeHTML(r.name)}</b>
          <span class="pill ${r.mode === "socratic" ? "sky" : ""}">${escapeHTML(r.mode || "normal")}</span>
        </div>
        <div class="tiny">${escapeHTML(r.topic)} · ${r.members} members</div>
      </div>
      <button type="button" class="btn ${r.id === state.activeRoomId ? "secondary" : "ghost"} small" onclick="joinAndLoadRoom(${r.id}, false)">${r.id === state.activeRoomId ? "Active" : "Enter →"}</button>
    </div>
  `).join("");
}

function openCreateRoomModal() {
  $("newRoomName").value = "";
  $("newRoomTopic").value = "";
  $("newRoomDesc").value = "";
  $("createRoomDialog").showModal();
}

async function submitCreateRoom() {
  const name = $("newRoomName").value.trim();
  const topic = $("newRoomTopic").value.trim() || "Open Study";
  const mode = $("newRoomMode").value;
  const description = $("newRoomDesc").value.trim() || "Collaborative study circle";
  if (!name) return notify("Enter a room name.");

  if (state.backendOnline && state.authenticated) {
    const r = await api("rooms", { name, topic, mode, description });
    $("createRoomDialog").close();
    state.activeRoomId = r.id;
    await loadRooms();
    return;
  }
  const r = { id: Date.now(), name, topic, mode, description, members: 1 };
  state.rooms.unshift(r);
  state._localMsgs[r.id] = [];
  $("createRoomDialog").close();
  joinAndLoadRoom(r.id, true);
}

async function joinAndLoadRoom(rid, silent) {
  if (state.socket && state.activeRoomId && state.activeRoomId !== rid) {
    state.socket.emit("leave_room", { room_id: state.activeRoomId });
  }
  state.activeRoomId = rid;
  const r = state.rooms.find((x) => x.id === rid);
  if (r) {
    $("chatTitle").textContent = r.name;
    $("chatDesc").textContent = `${r.topic} — ${r.description}`;
    $("roomModePill").textContent = r.mode === "socratic" ? "Socratic" : "Normal";
    $("toggleRoomModeBtn").textContent = r.mode === "socratic" ? "Switch Normal" : "Switch Socratic";
    syncRoomPomodoroUI(r);
  }
  $("roomSummaryDrawer").style.display = "none";

  if (state.backendOnline && state.authenticated) {
    await api(`rooms/${rid}/join`, {});
    initSocket();
    state.socket?.emit("join_room", { room_id: rid, user_name: state.user.name });
    state._lastMsgSig = "";
    await Promise.all([loadRoomMessages(true), loadRoomPolls()]);
    renderRooms();
    if (!silent) notify(`Joined ${r?.name || "circle"}.`);
    return;
  }
  state.messages = state._localMsgs[rid] || [];
  renderRooms();
  renderChatMessages(true);
}

function syncRoomPomodoroUI(room) {
  clearInterval(state.roomPomodoroTimerId);
  const btn = $("roomFocusBtn");
  btn.classList.toggle("on", Boolean(room.focus_active && room.pomodoro_started_at));
  if (!room.focus_active || !room.pomodoro_started_at) {
    $("roomPomodoroDisplay").textContent = "25:00";
    return;
  }
  const tick = () => {
    const elapsed = Math.max(1, Math.floor((Date.now() - Date.parse(room.pomodoro_started_at)) / 1000));
    const left = Math.max(0, (room.pomodoro_duration_sec || 1500) - elapsed);
    const m = Math.floor(left / 60);
    const s = left % 60;
    $("roomPomodoroDisplay").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    if (left <= 0) clearInterval(state.roomPomodoroTimerId);
  };
  tick();
  state.roomPomodoroTimerId = setInterval(tick, 1000);
}

async function toggleRoomPomodoro() {
  const r = state.rooms.find((x) => x.id === state.activeRoomId);
  if (!r || !state.backendOnline) return;
  const action = r.focus_active ? "stop" : "start";
  const res = await api(`rooms/${r.id}/pomodoro`, { action, duration_sec: 1500 });
  r.focus_active = res.focus_active ? 1 : 0;
  r.pomodoro_started_at = res.pomodoro_started_at;
  r.pomodoro_duration_sec = res.duration_sec;
  syncRoomPomodoroUI(r);
}

async function toggleRoomMode() {
  const r = state.rooms.find((x) => x.id === state.activeRoomId);
  if (!r) return;
  const next = r.mode === "socratic" ? "normal" : "socratic";
  if (state.backendOnline && state.authenticated) {
    await api(`rooms/${r.id}/mode`, { mode: next }, "PATCH");
  }
  r.mode = next;
  $("roomModePill").textContent = next === "socratic" ? "Socratic" : "Normal";
  $("toggleRoomModeBtn").textContent = next === "socratic" ? "Switch Normal" : "Switch Socratic";
  renderRooms();
  notify(`Room switched to ${next} mode.`);
}

async function loadRoomMessages(forceScroll = false) {
  if (!state.activeRoomId || !state.backendOnline || !state.authenticated) return;
  const incoming = await api(`rooms/${state.activeRoomId}/messages?limit=40`);
  const sig = JSON.stringify(incoming.map((m) => [m.id, m.helpful_count, m.pinned, m.voted]));
  if (!forceScroll && sig === state._lastMsgSig) return;
  state._lastMsgSig = sig;
  state.messages = incoming;
  renderChatMessages(forceScroll);
}

async function loadOlderMessages() {
  if (!state.messages.length || !state.backendOnline) return;
  const oldestId = state.messages[0].id;
  const older = await api(`rooms/${state.activeRoomId}/messages?limit=30&before_id=${oldestId}`);
  if (!older.length) return notify("Reached start of conversation.");
  state.messages = older.concat(state.messages);
  renderChatMessages(false);
}

function revealSocraticAnswer(mid) {
  const el = $("hiddenAns-" + mid);
  if (el) el.style.display = el.style.display === "none" ? "block" : "none";
}

function formatChatBody(text) {
  let safe = escapeHTML(text);
  safe = safe.replace(/```([\s\S]*?)```/g, (_, code) => `<pre class="chat-code"><code>${code.trim()}</code></pre>`);
  safe = safe.replace(/`([^`\n]+)`/g, (_, code) => `<code class="inline-code">${code}</code>`);
  return safe;
}

async function loadRoomPolls() {
  const area = $("roomPollArea");
  if (!area || !state.activeRoomId || !state.backendOnline || !state.authenticated) return;
  const polls = await api(`rooms/${state.activeRoomId}/polls`);
  area.innerHTML = polls.slice(0, 2).map((p) => `
    <div class="poll-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <b style="font-size:13px">Poll · ${escapeHTML(p.question)}</b>
        <span class="tiny">${p.total_votes} votes</span>
      </div>
      ${p.options.map((opt, idx) => {
        const cnt = p.counts[idx] || 0;
        const pct = p.total_votes ? Math.round((cnt / p.total_votes) * 100) : 0;
        return `<button type="button" class="poll-opt ${p.my_vote === idx ? "mine" : ""}" onclick="voteRoomPoll(${p.id}, ${idx})">
          <div class="poll-fill" style="width:${pct}%"></div>
          <span>${escapeHTML(opt)}</span>
          <span class="tiny">${pct}% (${cnt})</span>
        </button>`;
      }).join("")}
    </div>
  `).join("");
}

function openCreatePollModal() {
  if (!state.activeRoomId) return notify("Join a Study Circle first.");
  $("pollQuestionInput").value = "";
  $("pollOpt1").value = "";
  $("pollOpt2").value = "";
  $("pollOpt3").value = "";
  $("pollOpt4").value = "";
  $("createPollDialog").showModal();
}

async function submitCreatePoll() {
  const question = $("pollQuestionInput").value.trim();
  const options = [$("pollOpt1").value, $("pollOpt2").value, $("pollOpt3").value, $("pollOpt4").value].map((s) => s.trim()).filter(Boolean);
  if (!question || options.length < 2) return notify("Provide a question and at least 2 options.");
  if (!state.backendOnline) return notify("Polls require Flask server.");
  await api(`rooms/${state.activeRoomId}/polls`, { question, options });
  $("createPollDialog").close();
  await loadRoomPolls();
  notify("Concept poll posted!");
}

async function voteRoomPoll(pid, option_idx) {
  await api(`polls/${pid}/vote`, { option_idx });
  await loadRoomPolls();
}

function renderChatMessages(forceScroll = false) {
  const pinned = state.messages.filter((m) => m.pinned);
  const pinnedBar = $("pinnedBar");
  if (pinned.length) {
    pinnedBar.style.display = "block";
    pinnedBar.innerHTML = `<div class="tiny" style="font-weight:700;margin-bottom:4px">Pinned Insights (${pinned.length})</div>` +
      pinned.map((p) => `<div class="tiny">• <b>${escapeHTML(p.name)}:</b> ${escapeHTML(p.body)}</div>`).join("");
  } else {
    pinnedBar.style.display = "none";
  }

  const box = $("chat");
  const atBottom = forceScroll || (box.scrollHeight - box.scrollTop - box.clientHeight < 90);
  box.innerHTML = state.messages.map((m) => {
    const isMe = m.name === state.user.name;
    const isAI = m.msg_type === "ai" || m.name === "MindMate AI";
    return `<div class="msg ${isMe ? "me" : ""} ${isAI ? "ai" : ""}">
      <div class="msg-head"><b>${escapeHTML(m.name)}</b>${m.pinned ? `<span class="pill amber">Pinned</span>` : ""}</div>
      <div>${formatChatBody(m.body)}</div>
      ${m.hidden_answer ? `<div style="margin-top:6px"><button type="button" class="msg-act" onclick="revealSocraticAnswer(${m.id})">Reveal Full Answer</button><div id="hiddenAns-${m.id}" class="tiny" style="display:none;margin-top:6px;padding:8px;background:var(--bg);border-radius:8px">${escapeHTML(m.hidden_answer)}</div></div>` : ""}
      <div class="msg-actions">
        ${!isMe && !isAI ? `<button type="button" class="msg-act ${m.voted ? "voted" : ""}" onclick="endorseMessage(${m.id})">Helpful +25 XP (${m.helpful_count || 0})</button>` : `<span class="tiny">Helpful: ${m.helpful_count || 0}</span>`}
        <button type="button" class="msg-act" onclick="togglePinMessage(${m.id})">${m.pinned ? "Unpin" : "Pin insight"}</button>
      </div>
    </div>`;
  }).join("") || `<div class="empty-state">No messages yet.</div>`;
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function sendMessage(ask_ai) {
  if (!state.activeRoomId) return notify("Join a circle first.");
  let body = $("chatInput").value.trim();
  if (!body && ask_ai) body = "Can you help guide us on this topic?";
  if (!body) return;
  $("chatInput").value = "";

  if (state.backendOnline && state.authenticated) {
    await api(`rooms/${state.activeRoomId}/messages`, { body, ask_ai: Boolean(ask_ai) });
    await loadRoomMessages(true);
    return;
  }
  const list = state._localMsgs[state.activeRoomId] || (state._localMsgs[state.activeRoomId] = []);
  list.push({ id: Date.now(), name: state.user.name, msg_type: "chat", body, hidden_answer: "", helpful_count: 0, pinned: 0, voted: 0 });
  state.messages = list;
  saveLocalFallback();
  renderChatMessages(true);
}

async function endorseMessage(mid) {
  if (!state.backendOnline) return;
  const r = await api(`messages/${mid}/helpful`, {});
  await loadRoomMessages(false);
  await loadLeaderboard();
  notify(`Endorsed! +${r.xp_awarded} XP awarded to author.`);
}

async function togglePinMessage(mid) {
  if (!state.backendOnline) return;
  await api(`messages/${mid}/pin`, {});
  await loadRoomMessages(false);
}

async function summarizeCurrentRoom() {
  if (!state.activeRoomId || !state.backendOnline) return;
  const res = await api(`rooms/${state.activeRoomId}/summarize`, {});
  const box = $("roomSummaryDrawer");
  box.style.display = "block";
  box.innerHTML = `<b>${escapeHTML(res.summary)}</b><ul style="padding-left:18px;margin:6px 0">${(res.key_points || []).map((k) => `<li class="tiny">${escapeHTML(k)}</li>`).join("")}</ul>`;
}

async function makeFlashcardsFromChat() {
  if (!state.activeRoomId || !state.backendOnline) return;
  const created = await api(`rooms/${state.activeRoomId}/to-flashcards`, {});
  state.studySets.unshift(created);
  state.activeSetId = created.id;
  renderStudySetsUI();
  notify(`Created "${created.title}" (${created.cards.length} cards) from chat!`);
}

setInterval(() => {
  if (state.backendOnline && state.authenticated && $("rooms").classList.contains("active") && document.visibilityState === "visible") {
    loadRoomMessages(false);
  }
}, 4000);

/* ---------- Adaptive Timed Exam Engine & Tab-Switch Logging ---------- */
document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.exam.sessionId && state.backendOnline) {
    state.exam.tabSwitches += 1;
    $("tabSwitchPill").style.display = "inline-flex";
    $("tabSwitchPill").textContent = `Tab switches: ${state.exam.tabSwitches}`;
    api("exam/tab-switch", { session_id: state.exam.sessionId }).catch(() => {});
  }
});

function startPracticeFromCurrentSet() {
  $("examMode").value = "practice_notes";
  showPage("arena");
  startExamSession();
}

async function startExamSession() {
  clearInterval(state.exam.timerId);
  if (!state.backendOnline || !state.authenticated) return notify("Sign in to run server-scored adaptive exams.");

  const mode = $("examMode").value;
  const subj = $("examSubject").value;
  let data;
  if (mode === "practice_notes") {
    const set = activeSet();
    if (!set) return notify("Create a study set first.");
    data = await api("exam/practice-from-notes", { set_id: set.id });
  } else {
    data = await api("exam/start", { subject: subj, mode, duration_sec: 300 });
  }

  state.exam.sessionId = data.session_id;
  state.exam.totalQuestions = data.total_questions;
  state.exam.questionNumber = data.question_number;
  state.exam.currentQ = data.question;
  state.exam.pickedIdx = null;
  state.exam.expiresAt = Date.parse(data.expires_at);
  state.exam.tabSwitches = 0;

  $("examQuestionView").style.display = "block";
  $("examResultView").style.display = "none";
  $("tabSwitchPill").style.display = "none";
  $("examTimerPill").style.display = "inline-flex";

  state.exam.timerId = setInterval(() => {
    const left = Math.max(0, Math.floor((state.exam.expiresAt - Date.now()) / 1000));
    $("examTimerPill").textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
    if (left <= 0) {
      clearInterval(state.exam.timerId);
      notify("Server exam timer expired.");
    }
  }, 500);

  renderCurrentExamQ();
}

function setConfidence(level) {
  state.exam.currentConf = level;
  document.querySelectorAll(".conf-pill").forEach((b) => b.classList.toggle("active", b.dataset.conf === level));
}

function renderCurrentExamQ() {
  const q = state.exam.currentQ;
  if (!q) return;
  state.exam.pickedIdx = null;
  setConfidence("sure");
  $("qSubjectBadge").textContent = `${escapeHTML(q.subject)} · DIFFICULTY ${q.difficulty}/3 · ${escapeHTML(q.concept)}`;
  $("qTitle").textContent = `Question ${state.exam.questionNumber} of ${state.exam.totalQuestions}`;
  $("question").textContent = q.q;
  $("options").innerHTML = q.o.map((opt, idx) =>
    `<button type="button" class="quizopt" onclick="selectExamOpt(${idx})"><b>${String.fromCharCode(65 + idx)}.</b> <span>${escapeHTML(opt)}</span></button>`
  ).join("");
  $("quizFeedback").textContent = "Options shuffled server-side.";
  $("nextQ").disabled = true;
}

function selectExamOpt(idx) {
  state.exam.pickedIdx = idx;
  document.querySelectorAll("#options .quizopt").forEach((b, i) => b.classList.toggle("selected", i === idx));
  $("nextQ").disabled = false;
}

async function submitCurrentAnswer() {
  if (state.exam.pickedIdx === null || !state.exam.sessionId) return;
  const res = await api("exam/answer", {
    session_id: state.exam.sessionId,
    question_id: state.exam.currentQ.id,
    picked_index: state.exam.pickedIdx,
    confidence: state.exam.currentConf
  });
  if (!res.done) {
    state.exam.questionNumber = res.question_number;
    state.exam.currentQ = res.question;
    renderCurrentExamQ();
    return;
  }
  const finalRes = await api("exam/submit", { session_id: state.exam.sessionId });
  clearInterval(state.exam.timerId);
  state.exam.sessionId = null;
  $("examTimerPill").style.display = "none";
  renderExamResult(finalRes);
  await loadStatsAndDashboard();
  await loadLeaderboard();
}

function renderExamResult(res) {
  $("examQuestionView").style.display = "none";
  const box = $("examResultView");
  box.style.display = "block";
  const cal = res.calibration || {};
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
      <div>
        <div class="eyebrow">SERVER-SCORED SUMMARY</div>
        <h3 style="margin:2px 0">${res.score} / ${res.total} Correct · ${res.duration_sec}s</h3>
        <div class="tiny">Tab switches logged: ${res.tab_switches || 0} · ${res.counts_for_leaderboard ? `+${res.xp} Exam XP` : "Practice from Notes (0 Leaderboard XP)"}</div>
      </div>
      <button type="button" class="btn small" onclick="startExamSession()">New Exam</button>
    </div>
    <div class="matrix-grid">
      <div class="matrix-cell"><b style="color:var(--sage)">True Mastery: ${cal.true_mastery || 0}</b><div class="tiny">Confident + Correct</div></div>
      <div class="matrix-cell"><b style="color:var(--rose)">Illusion: ${cal.illusion || 0}</b><div class="tiny">Confident + Wrong</div></div>
      <div class="matrix-cell"><b style="color:var(--amber)">Lucky Guess: ${cal.lucky_guess || 0}</b><div class="tiny">Uncertain + Correct</div></div>
      <div class="matrix-cell"><b style="color:var(--sky)">Aware Gap: ${cal.aware_gap || 0}</b><div class="tiny">Uncertain + Wrong</div></div>
    </div>
    <div style="max-height:240px;overflow-y:auto">
      ${(res.review || []).map((r) => `
        <div class="task" style="align-items:flex-start">
          <div>
            <b>${escapeHTML(r.question)}</b>
            <div class="tiny">Concept: ${escapeHTML(r.concept)} · Correct: <b>${escapeHTML(r.options[r.correct])}</b></div>
            <div class="tiny">${escapeHTML(r.explanation || "")}</div>
          </div>
          <span class="pill ${r.is_correct ? "sage" : "rose"}">${r.is_correct ? "Correct" : "Weak Spot"}</span>
        </div>
      `).join("")}
    </div>
  `;
}

/* ---------- Leaderboard ---------- */
async function setLeaderboardPeriod(p) {
  state.lbPeriod = p;
  $("lbAllBtn").className = p === "all" ? "btn small" : "btn ghost small";
  $("lbWeekBtn").className = p === "weekly" ? "btn small" : "btn ghost small";
  $("lbHeading").textContent = p === "weekly" ? "Weekly exam standings" : "All-time exam standings";
  await loadLeaderboard();
}

async function loadLeaderboard() {
  if (state.backendOnline) {
    state.leaderboard = await api(`leaderboard?period=${state.lbPeriod}`);
  }
  renderLeaderboard();
}

function renderLeaderboard() {
  const list = state.leaderboard || [];
  const calm = Boolean(state.user.calm_mode);
  const renderRows = (compact) => {
    if (calm) return `<div class="empty-state">Calm Mode is active — leaderboard rankings hidden.</div>`;
    return (compact ? list.slice(0, 4) : list).map((p, i) => `
      <div class="rank-row">
        <div class="rank-num ${i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : ""}">${p.rank || i + 1}</div>
        <div class="avatar">${initials(p.name)}</div>
        <div><b>${escapeHTML(p.name)}</b><div class="tiny">${p.helpful_count || 0} helpful · ${p.accuracy || 0}% accuracy</div></div>
        <div style="margin-left:auto;text-align:right"><b>${p.exam_points || 0} <span class="tiny">exam pts</span></b></div>
      </div>
    `).join("") || `<div class="empty-state">No ranked attempts yet.</div>`;
  };
  $("miniRanks").innerHTML = renderRows(true);
  $("fullRanks").innerHTML = renderRows(false);
}

/* ---------- Peer Mentoring, Slots, Jitsi & Admin ---------- */
async function loadTutorsAndBookings() {
  if (state.backendOnline && state.authenticated) {
    const [tutors, bookings] = await Promise.all([api("tutors"), api("bookings")]);
    state.tutors = tutors;
    state.bookings = bookings;
  }
  renderTutors();
  renderBookings();
}

function renderTutors() {
  const q = ($("tutorSearch")?.value || "").trim().toLowerCase();
  const filtered = state.tutors.filter((t) =>
    t.name.toLowerCase().includes(q) || t.subjects.toLowerCase().includes(q) || (t.bio || "").toLowerCase().includes(q)
  );
  $("tutorGrid").innerHTML = filtered.map((t) => `
    <div class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px">
      <div>
        <div style="display:flex;align-items:center;gap:11px;margin-bottom:10px">
          <div class="avatar">${initials(t.name)}</div>
          <div>
            <h3 style="margin:0;font-size:18px">${escapeHTML(t.name)}</h3>
            <span class="tiny">★ ${t.avg_rating || "New"} · ${t.sessions_completed || 0} sessions</span>
          </div>
        </div>
        <span class="pill sage wrap-pill" style="margin-bottom:8px">${escapeHTML(t.subjects)}</span>
        <p class="tiny" style="margin:6px 0">${escapeHTML(t.bio || "")}</p>
        <div class="tiny">${(t.slots || []).length} open slots · ${t.helpful_count || 0} endorsements</div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--line);padding-top:12px;gap:10px">
        <strong style="font-size:18px;white-space:nowrap">₹${t.price} <span class="tiny">/ 30m</span></strong>
        <button type="button" class="btn small" onclick="openBookTutorModal(${t.id})">Book Session</button>
      </div>
    </div>
  `).join("") || `<div class="empty-state">No verified mentors match your filter.</div>`;
}

function openApplyTutorModal() { $("applyTutorDialog").showModal(); }

async function submitTutorApplication() {
  const subject = $("tutorSubjectsInput").value;
  const price = Number($("tutorPriceInput").value || 300);
  const availability = $("tutorAvailInput").value.trim() || "Weekdays · Evenings";
  const bio = $("tutorBioInput").value.trim();
  if (!state.backendOnline) return;
  await api("tutors/apply", { subject, price, availability, bio });
  $("applyTutorDialog").close();
  notify("Application submitted! An Admin can verify it in the Admin panel.");
}

async function openManageSlotsModal() {
  if (!state.backendOnline || !state.authenticated) return;
  const slots = await api("tutors/slots");
  $("mySlotsList").innerHTML = slots.map((s) => `<div class="task"><span>${escapeHTML(s.day_label)} · ${escapeHTML(s.time_label)}</span><span class="pill ${s.is_booked ? "amber" : "sage"}">${s.is_booked ? "Booked" : "Open"}</span></div>`).join("") || `<div class="tiny">No slots added yet.</div>`;
  $("manageSlotsDialog").showModal();
}

async function addTutorSlot() {
  const day_label = $("slotDayInput").value.trim();
  const time_label = $("slotTimeInput").value.trim();
  if (!day_label || !time_label) return;
  await api("tutors/slots", { day_label, time_label });
  $("slotDayInput").value = "";
  $("slotTimeInput").value = "";
  openManageSlotsModal();
}

function openBookTutorModal(tid) {
  const t = state.tutors.find((x) => x.id === tid);
  if (!t) return;
  state.bookingTargetTutor = t;
  $("bookTutorTitle").textContent = `Book ${t.name}`;
  $("bookTutorMeta").textContent = `${t.subjects} · ₹${t.price} / 30 min`;
  $("bookSlotSelect").innerHTML = (t.slots || []).length
    ? t.slots.map((s) => `<option value="${s.id}">${escapeHTML(s.day_label)} · ${escapeHTML(s.time_label)}</option>`).join("")
    : `<option value="">Flexible · Mentor coordinates</option>`;
  $("bookTutorDialog").showModal();
}

async function confirmTutorBooking() {
  const t = state.bookingTargetTutor;
  if (!t) return;
  const topic = $("bookTopicInput").value.trim() || "Concept Clarification";
  const slot_id = $("bookSlotSelect").value ? Number($("bookSlotSelect").value) : null;
  $("bookTutorDialog").close();

  const order = await api("bookings", { tutor_id: t.id, topic, slot_id });
  await loadTutorsAndBookings();
  if (!order.order_id) {
    notify(`Requested session with ${t.name}. Confirm to generate Jitsi Meet link!`);
    return;
  }
  const script = document.createElement("script");
  script.src = "https://checkout.razorpay.com/v1/checkout.js";
  script.onload = () => new Razorpay({
    key: order.key, order_id: order.order_id, name: "MindMate Peer Mentoring",
    handler: async (r) => { await api("payments/verify", r); await loadTutorsAndBookings(); notify("Paid! Jitsi Meet link ready."); }
  }).open();
  document.body.appendChild(script);
}

async function confirmBookingDemo(bid) {
  const r = await api(`bookings/${bid}/confirm`, {});
  await loadTutorsAndBookings();
  notify(`Session confirmed! Jitsi link: ${r.meet_link}`);
}

function openRateModal(bid) {
  state.ratingTargetBookingId = bid;
  $("rateBookingDialog").showModal();
}

async function submitBookingReview() {
  const bid = state.ratingTargetBookingId;
  if (!bid) return;
  await api(`bookings/${bid}/complete`, { rating: Number($("reviewRating").value), comment: $("reviewComment").value.trim() });
  $("rateBookingDialog").close();
  await loadTutorsAndBookings();
  notify("Session completed and mentor rated!");
}

async function declineBookingDemo(bid) {
  await api(`bookings/${bid}/decline`, {});
  await loadTutorsAndBookings();
  notify("Session request declined/cancelled.");
}

function renderBookings() {
  const myReqs = state.bookings.filter((b) => b.student_id === state.user.id || !b.tutor_id);
  const incomingReqs = state.bookings.filter((b) => b.tutor_id === state.user.id);

  const box = $("bookingList");
  box.innerHTML = myReqs.length ? myReqs.map((b) => `
    <div class="task" style="flex-wrap:wrap">
      <div>
        <b>${escapeHTML(b.tutor_name)} · ${escapeHTML(b.topic)}</b>
        <div class="tiny">${escapeHTML(b.slot)} · ₹${b.amount} · Status: <b>${escapeHTML(b.status)}</b></div>
        ${b.meet_link ? `<div class="tiny"><a href="${escapeHTML(b.meet_link)}" target="_blank" rel="noopener" style="color:var(--sky)">Join Jitsi Meet → ${escapeHTML(b.meet_link)}</a></div>` : ""}
      </div>
      <div style="display:flex;gap:6px;align-items:center">
        ${b.status === "requested" ? `<button type="button" class="btn small" onclick="confirmBookingDemo(${b.id})">Confirm &amp; Jitsi</button><button type="button" class="btn ghost small" onclick="declineBookingDemo(${b.id})">Cancel</button>` : ""}
        ${(b.status === "confirmed" || b.status === "paid") && !b.reviewed ? `<button type="button" class="btn secondary small" onclick="openRateModal(${b.id})">Complete &amp; Rate</button>` : ""}
        <span class="pill ${b.status === "completed" ? "sage" : b.status === "declined" ? "rose" : "amber"}">${escapeHTML(b.status)}</span>
      </div>
    </div>
  `).join("") : `<div class="empty-state">No mentoring sessions booked yet.</div>`;

  const incBox = $("incomingTutorList");
  if (incBox) {
    incBox.innerHTML = incomingReqs.length ? incomingReqs.map((b) => `
      <div class="task" style="flex-wrap:wrap">
        <div>
          <b>From: ${escapeHTML(b.student_name)} · ${escapeHTML(b.topic)}</b>
          <div class="tiny">${escapeHTML(b.slot)} · ₹${b.amount} · Status: <b>${escapeHTML(b.status)}</b></div>
          ${b.meet_link ? `<div class="tiny"><a href="${escapeHTML(b.meet_link)}" target="_blank" rel="noopener" style="color:var(--sky)">Open Jitsi Meet →</a></div>` : ""}
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          ${b.status === "requested" ? `<button type="button" class="btn small" onclick="confirmBookingDemo(${b.id})">Accept &amp; Jitsi</button><button type="button" class="btn ghost small" onclick="declineBookingDemo(${b.id})" style="color:var(--rose)">Decline</button>` : ""}
          <span class="pill ${b.status === "completed" ? "sage" : b.status === "declined" ? "rose" : "amber"}">${escapeHTML(b.status)}</span>
        </div>
      </div>
    `).join("") : `<div class="empty-state">No incoming mentoring requests yet.</div>`;
  }
}

/* ---------- Persistent Notifications Bell ---------- */
function updateNotifBadge(count) {
  const b = $("notifBadge");
  if (!b) return;
  b.textContent = String(count);
  b.style.display = count > 0 ? "grid" : "none";
}

async function openNotificationsModal() {
  if (!state.backendOnline || !state.authenticated) {
    $("notifList").innerHTML = `<div class="empty-state">Sign in to view live notifications.</div>`;
    $("notifDialog").showModal();
    return;
  }
  const data = await api("notifications");
  updateNotifBadge(data.unread_count);
  $("notifList").innerHTML = data.notifications.length ? data.notifications.map((n) => `
    <div class="task" style="cursor:pointer;opacity:${n.is_read ? 0.65 : 1}" onclick="jumpNotif('${escapeHTML(n.link_page)}', ${n.id})">
      <div>
        <b>${escapeHTML(n.title)}</b>
        <div class="tiny">${escapeHTML(n.body)}</div>
      </div>
      <span class="pill ${n.is_read ? "" : "sage"}">${n.is_read ? "Read" : "New"}</span>
    </div>
  `).join("") : `<div class="empty-state">All caught up — no notifications yet.</div>`;
  $("notifDialog").showModal();
}

async function markAllNotifsRead() {
  if (!state.backendOnline) return;
  await api("notifications/read", {});
  updateNotifBadge(0);
  openNotificationsModal();
}

async function jumpNotif(page, nid) {
  $("notifDialog").close();
  if (state.backendOnline) await api("notifications/read", { id: nid }).catch(() => {});
  showPage(page || "home");
  loadStatsAndDashboard();
}

/* ---------- Admin Verification Panel ---------- */
async function loadAdminTutors() {
  if (!state.user.is_admin || !state.backendOnline) return;
  const rows = await api("admin/tutors");
  $("adminTutorList").innerHTML = rows.map((t) => `
    <div class="task">
      <div>
        <b>${escapeHTML(t.name)} (${escapeHTML(t.email)})</b>
        <div class="tiny">${escapeHTML(t.subjects)} · ₹${t.price}/30m</div>
        <div class="tiny">${escapeHTML(t.bio)}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="pill ${t.verified ? "sage" : "amber"}">${t.verified ? "Verified" : "Pending"}</span>
        <button type="button" class="btn small" onclick="adminVerify(${t.id}, ${!t.verified})">${t.verified ? "Revoke" : "Verify Tutor"}</button>
      </div>
    </div>
  `).join("") || `<div class="empty-state">No tutor applications.</div>`;
}

async function adminVerify(uid, verified) {
  await api(`admin/tutors/${uid}/verify`, { verified });
  await loadAdminTutors();
  await loadTutorsAndBookings();
  notify(verified ? "Tutor verified!" : "Tutor verification revoked.");
}

/* ---------- Export & Bootstrap ---------- */
function exportPortfolio() {
  const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), user: state.user, stats: state.stats, study_sets: state.studySets }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "mindmate-closed-loop-portfolio.json";
  a.click();
  URL.revokeObjectURL(url);
}

async function bootstrapSession() {
  const user = await api("me");
  state.user = user;
  state.authenticated = true;
  showAppShell();
  renderUserHeader();
  await Promise.all([loadStatsAndDashboard(), loadStudySets(), loadRooms(), loadLeaderboard(), loadTutorsAndBookings(), loadReviewForecast()]);
  await flushOfflineQueue();
  if (window.location.pathname === "/admin" && state.user.is_admin) showPage("admin");
}

async function initApp() {
  const savedTheme = localStorage.getItem("mindmate_theme");
  if (savedTheme === "light" || savedTheme === "dark") {
    document.documentElement.setAttribute("data-theme", savedTheme);
    $("themeLabel").textContent = savedTheme === "dark" ? "Graph Light" : "Matiks Dark";
  }
  renderFocusClock();

  const isStaticPagesHost = window.location.hostname.endsWith("github.io") || !window.location.protocol.startsWith("http");

  if ("serviceWorker" in navigator && window.location.protocol.startsWith("http") && !isStaticPagesHost) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  try {
    if (!isStaticPagesHost) {
      const h = await fetch("/api/health");
      if (h.ok) {
        const info = await h.json();
        state.backendOnline = true;
        state.csrfToken = info.csrf_token || "";
        $("modeBadge").textContent = info.ai_configured ? "Closed-Loop · Gemini AI Active" : "Closed-Loop · Local Fallback Active";
        $("aiStatusHint").textContent = info.ai_configured ? "Gemini AI + OCR ready" : "Local fallback active (no API key needed)";
        if (!info.authenticated) {
          showAuthGate("signin");
          return;
        }
        await bootstrapSession();
        return;
      }
    }
  } catch (_) {}

  state.backendOnline = false;
  seedLocalFallback();
  const savedLocalEmail = localStorage.getItem("mindmate_local_session");
  if (savedLocalEmail && _localAccounts()[savedLocalEmail]) {
    const acc = _localAccounts()[savedLocalEmail];
    state.user = { ...state.user, name: acc.name, email: savedLocalEmail, role_title: acc.role_title, language: acc.language };
    state.authenticated = true;
    renderOfflineWorkspace();
  } else {
    showAuthGate("signin");
  }
}

window.addEventListener("resize", renderMiniGraph);
initApp();
