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
  math: {
    subject: "Mathematics",
    title: "Linear Algebra & Probability",
    notes:
      "Eigenvalues: Scalar λ such that linear transformation Av equals λv for eigenvector v.\n" +
      "Bayes Theorem updates prior probability P(H) after observing evidence E via P(H|E).\n" +
      "Matrices are invertible if and only if their determinant is non-zero.\n" +
      "Derivatives measure instantaneous rate of change of a function with respect to a variable.\n" +
      "Integrals compute accumulated area or total change over an interval.\n" +
      "Variance measures expected squared deviation from the mean and scales by k^2."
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

const STOPWORDS = new Set("a an the is are was were be been being in on at to for of by with from as into and or but if then that this these those it its they their which who what when where how why can could will would should has have had do does did not no such more most some many each other than also very through between using produces produce produced converts convert converted stores store stored requires require required keeps keep kept speeds speed used use uses makes make made allows allow allowed reduces reduce halves half process called known given gives takes wait waits waiting happens happen maps map divides divide occurs occur measures measure computes compute updates update guarantees guarantee lowers lower translates translate properties catalysts energy growth change area organelle scalar transformation instantaneous system rate interval value values array number numbers".split(" "));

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

function jsArg(val) {
  return escapeHTML(JSON.stringify(String(val ?? "")));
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
    const mDef = sent.match(/^([A-Za-z0-9 \-_/()]{2,46}?)\s+(?:is|are|occurs|occur|happens|happen|maps|map|divides|divide|reduces|reduce|translates|translate|lowers|lower|stores|store|produces|produce|measures|measure|computes|compute|updates|update|guarantees|guarantee|speeds up)\s+(.+)$/i);
    if (mDef && mDef[1].trim().split(/\s+/).length <= 4 && !STOPWORDS.has(mDef[1].trim().toLowerCase())) {
      const parts = mDef[1].trim().split(/\s+/);
      const c = (parts.length === 2 && STOPWORDS.has(parts[1].toLowerCase())) ? parts[0] : mDef[1].trim();
      return { id: Date.now() + idx, concept: c, question: `Explain ${c} from your notes:`, answer: sent, card_type: "concept", mastered: 0, reps: 0, interval_days: 0, due_on: today };
    }
    const mCap = sent.match(/^([A-Z][A-Za-z0-9\-]*(?:\s+[A-Z][A-Za-z0-9\-]*)?)\b/);
    const capCandidate = mCap && !STOPWORDS.has(mCap[1].toLowerCase()) ? mCap[1].trim() : "";
    const t = capCandidate || terms[idx] || `Concept ${idx + 1}`;
    return { id: Date.now() + idx, concept: t, question: `Explain ${t} from your notes:`, answer: sent, card_type: "concept", mastered: 0, reps: 0, interval_days: 0, due_on: today };
  });
  const concepts = [...new Set(cards.map((c) => c.concept))].slice(0, 12).map((name, i) => ({
    id: Date.now() + 100 + i, name, summary: cards.find((c) => c.concept === name)?.answer || name,
    mastery_score: /deadlock|thrashing|mitosis|bayes/i.test(name) ? 20 : 80
  }));
  const edges = concepts.slice(1).map((c, idx) => ({ id: idx + 1, source_concept_id: concepts[0].id, target_concept_id: c.id, relation: "prerequisite" }));
  return {
    id: Date.now() + Math.floor(Math.random() * 1000), title: customTitle || `${subject} · ${terms[0] || "Notes"}`, subject, language: state.user.language || "English",
    source_notes: notes, summary: { takeaways: sents.slice(0, 4), key_terms: terms.slice(0, 8), word_count: notes.split(/\s+/).length, reading_minutes: 1 },
    concepts, edges, cards, mastered_count: 0, due_count: cards.length
  };
}

function seedLocalFallback() {
  try {
    const raw = localStorage.getItem("mindmate_studio_v6");
    if (raw) {
      Object.assign(state, JSON.parse(raw));
      return;
    }
    const cachedSetsRaw = localStorage.getItem("mindmate_cached_sets");
    if (cachedSetsRaw) {
      const parsedSets = JSON.parse(cachedSetsRaw);
      if (Array.isArray(parsedSets) && parsedSets.length) {
        state.studySets = parsedSets;
        state.activeSetId = parsedSets[0].id;
      }
    }
  } catch (_) {}
  if (!state.studySets.length) {
    const cs = localBuildSet(SAMPLES.cs.notes, "Computer Science", SAMPLES.cs.title);
    cs.cards.forEach((c) => {
      const weak = /deadlock|thrashing/i.test(c.concept);
      c.mastered = weak ? 0 : 1;
      c.interval_days = weak ? 0 : 24;
    });
    const bio = localBuildSet(SAMPLES.bio.notes, "Biology", SAMPLES.bio.title);
    bio.cards.forEach((c) => {
      const weak = /mitosis/i.test(c.concept);
      c.mastered = weak ? 0 : 1;
      c.interval_days = weak ? 0 : 24;
    });
    const math = localBuildSet(SAMPLES.math.notes, "Mathematics", SAMPLES.math.title);
    math.cards.forEach((c) => {
      const weak = /bayes/i.test(c.concept);
      c.mastered = weak ? 0 : 1;
      c.interval_days = weak ? 0 : 24;
    });
    state.studySets = [cs, bio, math];
    state.activeSetId = cs.id;
  }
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
  state._localPolls = {
    1: [{ id: 1, question: "Which Coffman condition does global lock ordering eliminate?", options: ["Mutual Exclusion", "Hold and Wait", "Circular Wait", "No Preemption"], counts: [0, 1, 3, 0], total_votes: 4, my_vote: null }],
    2: [{ id: 2, question: "How many haploid cells result from meiosis?", options: ["Two diploid", "Two haploid", "Four haploid", "Four diploid"], counts: [0, 0, 2, 0], total_votes: 2, my_vote: 2 }]
  };
  state._localNotifs = [
    { id: 1, kind: "booking", title: "Session Confirmed with Arjun Shah", body: "Thursday 7:30 PM — Deadlock Prevention Jitsi link is ready.", link_page: "tutors", is_read: 0 },
    { id: 2, kind: "xp", title: "+25 XP Helpful Endorsement", body: "Priya Mehta endorsed your note on Meiosis crossing-over.", link_page: "rooms", is_read: 0 }
  ];
  state._localAdminTutors = [
    { id: 6, name: "Kabir Sen", email: "kabir.sen@mindmate.edu", subjects: "Computer Science · Paging · Virtual Memory", bio: "MCA Sem 2 topper awaiting Faculty Coordinator approval.", price: 200, verified: 0 },
    { id: 3, name: "Arjun Shah", email: "arjun.shah@mindmate.edu", subjects: "Computer Science · Deadlock · 3NF · SQL Indexing", bio: "PostgreSQL query optimization mentor.", price: 250, verified: 1 },
    { id: 2, name: "Riya Kapoor", email: "riya.kapoor@mindmate.edu", subjects: "Mathematics · Calculus · Linear Algebra · Probability", bio: "Visual-first proof coach.", price: 350, verified: 1 }
  ];
}

function saveLocalFallback() {
  if (state.backendOnline) return;
  try {
    localStorage.setItem("mindmate_studio_v6", JSON.stringify({
      user: state.user, studySets: state.studySets, activeSetId: state.activeSetId,
      rooms: state.rooms, _localMsgs: state._localMsgs, _localPolls: state._localPolls,
      _localNotifs: state._localNotifs, _localAdminTutors: state._localAdminTutors,
      bookings: state.bookings, leaderboard: state.leaderboard
    }));
  } catch (_) {}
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
  if (!state.authenticated) return;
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
  renderChatMessages(true);
  renderLocalPolls();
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
    <button type="button" class="btn small" onclick="${dm.action === "explain" ? "openStudyTab('feynman')" : `showPage(${jsArg(dm.action)})`}">Launch Mission →</button>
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
      `<div class="heat-cell ${cell.intensity ? "l" + cell.intensity : ""}" title="${escapeHTML(cell.date)}: ${cell.minutes} min"></div>`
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
  const today = new Date().toISOString().slice(0, 10);
  const allCards = state.studySets.flatMap((s) => s.cards || []);
  const dueCards = allCards.filter((c) => (c.due_on || today) <= today);
  const subjMap = {};
  for (const s of state.studySets) {
    const bucket = subjMap[s.subject] || { m: 0, t: 0 };
    for (const c of s.cards || []) {
      bucket.t += 1;
      if (c.mastered || (c.interval_days || 0) >= 21) bucket.m += 1;
    }
    subjMap[s.subject] = bucket;
  }
  const subject_mastery = Object.entries(subjMap).map(([subject, b]) => ({
    subject, percent: b.t ? Math.round((b.m / b.t) * 100) : 0, cards_mastered: b.m, cards_total: b.t
  }));
  const weak = state.studySets.flatMap((s) => (s.concepts || []).map((c) => ({
    concept_id: c.id, set_id: s.id, name: c.name, summary: c.summary, mastery_score: c.mastery_score, subject: s.subject,
    recommended_room: state.rooms.find((r) => (r.topic || "").toLowerCase().includes((s.subject || "").toLowerCase())) || state.rooms[0],
    recommended_tutor: state.tutors.find((t) => t.subjects.toLowerCase().includes((s.subject || "").toLowerCase())) || state.tutors[0],
    loop_steps: {
      cards_done: (s.cards || []).some((k) => k.concept.toLowerCase() === c.name.toLowerCase() && k.last_rating),
      explained_done: c.mastery_score >= 70,
      circle_done: false,
      retested_done: c.mastery_score >= 75
    }
  }))).sort((a, b) => a.mastery_score - b.mastery_score).slice(0, 3);
  const conquered = state.studySets.flatMap((s) => (s.concepts || []).filter((c) => c.mastery_score >= 75).map((c) => ({
    concept_id: c.id, name: c.name, mastery_score: c.mastery_score, subject: s.subject
  }))).slice(0, 6);
  const lb = state.leaderboard || [];
  const rankIdx = lb.findIndex((p) => p.name === state.user.name);
  const meRow = lb[rankIdx] || { exam_points: 0, accuracy: 0 };
  const unreadCount = (state._localNotifs || []).filter((n) => !n.is_read).length;
  renderStatsWidgets({
    user: state.user, streak: state.user.streak_days || 4,
    global_rank: rankIdx >= 0 ? rankIdx + 1 : lb.length + 1,
    exam_points: meRow.exam_points || 0,
    flashcards_total: allCards.length, flashcards_due: dueCards.length,
    flashcard_xp_today: state.user._localCardXpToday || 0, flashcard_xp_cap: 100,
    accuracy: meRow.accuracy || 0, sessions_completed: state.user._localSessions || 2, feynman_count: state.user._localFeynman || 1,
    unread_notifications: unreadCount,
    weak_spots: weak, conquered_spots: conquered,
    upcoming_revision: state.studySets.map((s) => ({
      set_id: s.id, title: s.title, subject: s.subject,
      due_count: (s.cards || []).filter((c) => (c.due_on || today) <= today).length, total_cards: (s.cards || []).length
    })),
    daily_mission: dueCards.length
      ? { title: `Clear ${Math.min(5, dueCards.length)} due spaced-repetition cards`, action: "study", reward: "+20 XP upon card mastery" }
      : { title: weak[0] ? `Strengthen weak concept: ${weak[0].name}` : "Take an adaptive practice check", action: weak[0] ? "explain" : "arena", reward: "Raises concept mastery" },
    recent_attempts: state._localAttempts || [],
    heatmap: Array.from({ length: 84 }, (_, i) => ({ date: `Day ${i + 1}`, intensity: i > 78 ? ((i % 3) + 1) : 0, minutes: i > 78 ? 25 : 0 })),
    subject_mastery,
    achievements: [
      { title: "Century Deck", description: "Created 100+ flashcards across your sets", rule_hint: "100+ cards", unlocked: allCards.length >= 100 },
      { title: "7-Day Rhythm", description: "7 consecutive days of learning activity", rule_hint: "7-day streak", unlocked: (state.user.streak_days || 0) >= 7 },
      { title: "Commons Top 10", description: "Ranked in top 10 by verified exam points", rule_hint: "Top 10 rank", unlocked: (meRow.exam_points || 0) > 0 },
      { title: "Helpful Teammate", description: "5+ helpful endorsements in Study Circles", rule_hint: "5+ endorsements", unlocked: (state.user.helpful_count || 0) >= 5 },
      { title: "Unhurried Mind", description: "Logged 60+ deep Pomodoro focus minutes", rule_hint: "60+ focus min", unlocked: (state.user.focus_minutes || 0) >= 60 }
    ]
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
          <button type="button" class="btn ghost small" onclick="goConceptCards(${w.set_id}, ${jsArg(w.name)})">Cards</button>
          <button type="button" class="btn ghost small" onclick="goConceptExplain(${w.set_id}, ${w.concept_id}, ${jsArg(w.name)})">Explain</button>
          ${roomId ? `<button type="button" class="btn ghost small" onclick="goConceptRoom(${roomId})">Circle</button>` : ""}
          <button type="button" class="btn small" onclick="goConceptTutor(${jsArg(tutorSubject)})">Tutor</button>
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
  const btn = $("generateSetBtn");
  if (btn) btn.disabled = true;
  try {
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
    state.cardIndex = 0;
    state.cardConceptFilter = null;
    saveLocalFallback();
    renderStudySetsUI();
    renderLocalStatsFallback();
    loadReviewForecast();
    notify(`Synthesized ${created.concepts.length} concepts & ${created.cards.length} cards.`);
  } finally {
    if (btn) btn.disabled = false;
  }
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
  const fl = state.cardConceptFilter.toLowerCase();
  const exact = set.cards.filter((c) => (c.concept || "").toLowerCase() === fl);
  if (exact.length) return exact;
  const mention = set.cards.filter((c) => (c.answer || "").toLowerCase().includes(fl) || (c.question || "").toLowerCase().includes(fl));
  return mention.length ? mention : set.cards;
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
  else { renderLocalStatsFallback(); renderMiniGraph(); }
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
  else { renderLocalStatsFallback(); renderMiniGraph(); }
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

function _queueOfflineCardReview(card, grade) {
  const q = JSON.parse(localStorage.getItem("mindmate_offline_reviews") || "[]");
  q.push({ card_id: card.id, grade });
  localStorage.setItem("mindmate_offline_reviews", JSON.stringify(q));
  $("offlineBadge").style.display = "inline-flex";
  notify(`Offline: queued "${grade}" review for ${card.concept}.`);
}

async function rateCard(grade) {
  const cards = filteredCards();
  const card = cards[state.cardIndex];
  if (!card) return;

  if (!navigator.onLine && state.backendOnline) {
    _queueOfflineCardReview(card, grade);
    nextCard();
    return;
  }

  if (state.backendOnline && state.authenticated) {
    try {
      const res = await api(`cards/${card.id}/review`, { grade });
      Object.assign(card, { reps: res.reps, interval_days: res.interval_days, ease: res.ease, mastered: res.mastered, due_on: res.due_on, last_rating: grade });
      renderCurrentCard();
      loadReviewForecast();
      loadStatsAndDashboard();
      notify(res.xp_gained ? `Mastered (≥21d)! +${res.xp_gained} XP` : `SM-2 scheduled in ${res.interval_days}d (${grade}).`);
      nextCard();
      return;
    } catch (err) {
      if (!navigator.onLine || /Failed to fetch|NetworkError/i.test(err.message || "")) {
        _queueOfflineCardReview(card, grade);
        nextCard();
        return;
      }
      throw err;
    }
  }
  let reps = Number(card.reps || 0);
  let interval = Number(card.interval_days || 0);
  let ease = Number(card.ease || 2.5);
  if (grade === "again") { reps = 0; interval = 0; ease = Math.max(1.3, ease - 0.2); }
  else if (grade === "hard") { reps = Math.max(1, reps); interval = interval ? Math.max(1, Math.round(interval * 1.2)) : 1; ease = Math.max(1.3, ease - 0.15); }
  else if (grade === "easy") { reps += 1; interval = reps === 1 ? 4 : reps === 2 ? 12 : Math.max(5, Math.round(interval * ease * 1.35)); ease = Math.min(3.0, ease + 0.15); }
  else { reps += 1; interval = reps === 1 ? 1 : reps === 2 ? 6 : Math.max(2, Math.round(interval * ease)); }
  const dueDt = new Date(Date.now() + interval * 86400000).toISOString().slice(0, 10);
  Object.assign(card, { reps, interval_days: interval, ease: Number(ease.toFixed(2)), mastered: interval >= 21 ? 1 : 0, due_on: dueDt, last_rating: grade });
  const set = activeSet();
  const cNode = set?.concepts?.find((x) => x.name.toLowerCase() === (card.concept || "").toLowerCase());
  if (cNode) {
    cNode.mastery_score = card.mastered ? Math.max(cNode.mastery_score || 0, 85) : Math.max(cNode.mastery_score || 0, Math.min(75, interval * 5));
  }
  saveLocalFallback();
  renderCurrentCard();
  loadReviewForecast();
  renderLocalStatsFallback();
  notify(card.mastered ? "Mastered (≥21d)! +20 XP" : `SM-2 scheduled in ${interval}d (${grade}).`);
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
    const today = new Date();
    const todayIso = today.toISOString().slice(0, 10);
    const cards = state.studySets.flatMap((s) => s.cards || []);
    const days = Array.from({ length: 7 }, (_, i) => {
      const iso = new Date(today.getTime() + i * 86400000).toISOString().slice(0, 10);
      const count = cards.filter((c) => {
        const d = c.due_on || todayIso;
        return d === iso || (i === 0 && d < todayIso);
      }).length;
      return { date: iso, count };
    });
    const maxVal = Math.max(1, ...days.map((d) => d.count));
    $("forecastMeta").textContent = `${days[0]?.count || 0} due today · Offline SM-2`;
    $("forecastBox").innerHTML = days.map((d, i) => `
      <div class="forecast-col" title="${escapeHTML(d.date)}: ${d.count} due">
        <span class="tiny">${d.count}</span>
        <div class="forecast-bar" style="height:${Math.max(6, Math.round((d.count / maxVal) * 70))}px"></div>
        <span class="tiny">${i === 0 ? "Today" : escapeHTML(d.date.slice(5))}</span>
      </div>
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

  let res;
  if (state.backendOnline && state.authenticated) {
    res = await api("explain", { concept_id: concept.id, concept: concept.name, text });
  } else {
    const refTokens = [...new Set((`${concept.name} ${concept.summary || ""}`.toLowerCase().match(/\b[a-z][a-z0-9\-]{2,}\b/g) || []).filter((t) => !STOPWORDS.has(t)))].slice(0, 8);
    const low = text.toLowerCase();
    const covered = refTokens.filter((t) => low.includes(t));
    const missing = refTokens.filter((t) => !low.includes(t));
    const words = text.split(/\s+/).length;
    const cov = refTokens.length ? covered.length / refTokens.length : 0.5;
    const hasAnalogy = /\b(like|imagine|for example|such as|similar to|acts like|think of)\b/.test(low);
    let score = Math.round(28 + cov * 50 + (hasAnalogy ? 12 : 0) + (words >= 12 ? 10 : Math.min(8, words * 0.6)));
    if (words < 6) score = Math.min(score, 26);
    score = Math.max(15, Math.min(96, score));
    concept.mastery_score = Math.round((Number(concept.mastery_score || 0) + score) / 2);
    state.user._localFeynman = (state.user._localFeynman || 1) + 1;
    state.user.total_xp = (state.user.total_xp || 0) + (score >= 70 ? 20 : 10);
    saveLocalFallback();
    res = {
      score,
      strength_tag: score >= 80 ? "Feynman Ready" : score >= 58 ? "Growing Clarity" : "Needs Grounding",
      correct_points: covered.length ? covered.slice(0, 4).map((t) => `Connected '${t}'`) : ["Plain-language attempt logged."],
      gaps: missing.slice(0, 4).map((t) => `Connect '${t}'`),
      misconceptions: words < 8 ? ["Too brief — explain cause and effect."] : [],
      follow_up_question: missing[0] ? `How does '${missing[0]}' fit into ${concept.name}?` : `Give one real-world example of ${concept.name}.`,
      xp_gained: score >= 70 ? 20 : 10,
      concept_mastery: concept.mastery_score
    };
  }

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
  else { renderLocalStatsFallback(); renderMiniGraph(); }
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
        <button type="button" class="btn small" onclick="goConceptCards(${set.id}, ${jsArg(nodeObj.name)})">Review Cards</button>
        <button type="button" class="btn secondary small" onclick="goConceptExplain(${set.id}, ${nodeObj.id}, ${jsArg(nodeObj.name)})">Explain Back</button>
        <button type="button" class="btn ghost small" onclick="quickQuizSubject(${jsArg(subj)})">Quick Quiz</button>
        ${room ? `<button type="button" class="btn ghost small" onclick="goConceptRoom(${room.id})">Study Circle</button>` : ""}
        <button type="button" class="btn ghost small" onclick="goConceptTutor(${jsArg(subj)})">Find Tutor</button>
      </div>
    </div>
  `;
}

function quickQuizSubject(subj) {
  showPage("arena");
  const sel = $("examSubject");
  sel.value = [...sel.options].some((o) => o.value === subj) ? subj : "All";
  startExamSession();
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
  renderLocalPolls();
}

function syncRoomPomodoroUI(room) {
  clearInterval(state.roomPomodoroTimerId);
  const btn = $("roomFocusBtn");
  btn.classList.toggle("on", Boolean(room.focus_active && room.pomodoro_started_at));
  if (!room.focus_active || !room.pomodoro_started_at) {
    $("roomPomodoroDisplay").textContent = "25:00";
    return;
  }
  const calcLeft = () => {
    const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(room.pomodoro_started_at)) / 1000));
    return Math.max(0, (room.pomodoro_duration_sec || 1500) - elapsed);
  };
  let wasRunning = calcLeft() > 0;
  const tick = () => {
    const left = calcLeft();
    const m = Math.floor(left / 60);
    const s = left % 60;
    $("roomPomodoroDisplay").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    if (left <= 0) {
      clearInterval(state.roomPomodoroTimerId);
      if (wasRunning) {
        wasRunning = false;
        room.focus_active = 0;
        btn.classList.remove("on");
        commitFocusMinutes(Math.max(1, Math.round((room.pomodoro_duration_sec || 1500) / 60)), `Circle Sprint · ${room.name}`);
      }
    }
  };
  tick();
  state.roomPomodoroTimerId = setInterval(tick, 1000);
}

async function toggleRoomPomodoro() {
  const r = state.rooms.find((x) => x.id === state.activeRoomId);
  if (!r) return;
  if (!state.backendOnline) {
    r.focus_active = r.focus_active && r.pomodoro_started_at ? 0 : 1;
    r.pomodoro_started_at = r.focus_active ? new Date().toISOString() : null;
    r.pomodoro_duration_sec = 1500;
    saveLocalFallback();
    syncRoomPomodoroUI(r);
    notify(r.focus_active ? "Synced 25-min room Pomodoro started." : "Room Pomodoro paused.");
    return;
  }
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
  const blocks = [];
  safe = safe.replace(/```([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre class="chat-code"><code>${code.trim()}</code></pre>`);
    return `__CODEBLOCK_${blocks.length - 1}__`;
  });
  safe = safe.replace(/`([^`\n]+)`/g, (_, code) => `<code class="inline-code">${code}</code>`);
  safe = safe.replace(/\n/g, "<br>");
  blocks.forEach((b, idx) => { safe = safe.replace(`__CODEBLOCK_${idx}__`, b); });
  return safe;
}

function renderLocalPolls() {
  const area = $("roomPollArea");
  if (!area || state.backendOnline) return;
  const polls = (state._localPolls || {})[state.activeRoomId] || [];
  renderPollsList(polls);
}

function renderPollsList(polls) {
  const area = $("roomPollArea");
  if (!area) return;
  area.innerHTML = (polls || []).slice(0, 2).map((p) => `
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

async function loadRoomPolls() {
  if (!state.activeRoomId) return;
  if (!state.backendOnline || !state.authenticated) return renderLocalPolls();
  const polls = await api(`rooms/${state.activeRoomId}/polls`);
  renderPollsList(polls);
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
  if (!state.backendOnline) {
    state._localPolls = state._localPolls || {};
    const list = state._localPolls[state.activeRoomId] || (state._localPolls[state.activeRoomId] = []);
    list.unshift({ id: Date.now(), question, options, counts: options.map(() => 0), total_votes: 0, my_vote: null });
    saveLocalFallback();
    $("createPollDialog").close();
    renderLocalPolls();
    notify("Concept poll posted!");
    return;
  }
  await api(`rooms/${state.activeRoomId}/polls`, { question, options });
  $("createPollDialog").close();
  await loadRoomPolls();
  notify("Concept poll posted!");
}

async function voteRoomPoll(pid, option_idx) {
  if (!state.backendOnline) {
    const list = (state._localPolls || {})[state.activeRoomId] || [];
    const poll = list.find((p) => p.id === pid);
    if (!poll) return;
    if (poll.my_vote !== null && poll.my_vote !== undefined) {
      poll.counts[poll.my_vote] = Math.max(0, (poll.counts[poll.my_vote] || 0) - 1);
    } else {
      poll.total_votes += 1;
    }
    poll.my_vote = option_idx;
    poll.counts[option_idx] = (poll.counts[option_idx] || 0) + 1;
    saveLocalFallback();
    renderLocalPolls();
    return;
  }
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
    const isMe = (m.user_id && m.user_id === state.user.id) || m.name === state.user.name;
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
  list.push({ id: Date.now(), user_id: state.user.id, name: state.user.name, msg_type: "chat", body, hidden_answer: "", helpful_count: 0, pinned: 0, voted: 0 });
  if (ask_ai) {
    const room = state.rooms.find((x) => x.id === state.activeRoomId);
    const isSoc = room?.mode === "socratic";
    list.push({
      id: Date.now() + 1,
      name: "MindMate AI",
      msg_type: "ai",
      body: isSoc
        ? `Socratic hint on “${body.slice(0, 60)}”: identify the invariant rule first, then ask what breaks if one condition changes.`
        : `Explanation: break “${body.slice(0, 60)}” down by core definition, how it operates step-by-step, and one boundary case.`,
      hidden_answer: isSoc ? `Full answer: define “${body.slice(0, 65)}” concretely, trace one step-by-step example, and check what removes the bottleneck.` : "",
      helpful_count: 0,
      pinned: 0,
      voted: 0
    });
  }
  state.messages = list;
  saveLocalFallback();
  renderChatMessages(true);
}

async function endorseMessage(mid) {
  if (!state.backendOnline) {
    const m = state.messages.find((x) => x.id === mid);
    if (!m || m.voted || m.name === state.user.name || m.msg_type === "ai") return notify("Already endorsed or self-vote blocked.");
    m.voted = 1;
    m.helpful_count = (m.helpful_count || 0) + 1;
    saveLocalFallback();
    renderChatMessages(false);
    notify(`Endorsed ${m.name}! +25 XP awarded.`);
    return;
  }
  const r = await api(`messages/${mid}/helpful`, {});
  await loadRoomMessages(false);
  await loadLeaderboard();
  notify(`Endorsed! +${r.xp_awarded} XP awarded to author.`);
}

async function togglePinMessage(mid) {
  if (!state.backendOnline) {
    const m = state.messages.find((x) => x.id === mid);
    if (!m) return;
    m.pinned = m.pinned ? 0 : 1;
    saveLocalFallback();
    renderChatMessages(false);
    return;
  }
  await api(`messages/${mid}/pin`, {});
  await loadRoomMessages(false);
}

async function summarizeCurrentRoom() {
  if (!state.activeRoomId) return;
  if (!state.backendOnline) {
    const r = state.rooms.find((x) => x.id === state.activeRoomId);
    const box = $("roomSummaryDrawer");
    const pts = state.messages.filter((m) => m.msg_type !== "ai").slice(-3).map((m) => `${m.name}: ${m.body.slice(0, 110)}`);
    box.style.display = "block";
    box.innerHTML = `<b>Summary of ${escapeHTML(r?.name || "Circle")} (${state.messages.length} msgs)</b><ul style="padding-left:18px;margin:6px 0">${pts.map((k) => `<li class="tiny">${escapeHTML(k)}</li>`).join("")}</ul>`;
    return;
  }
  const res = await api(`rooms/${state.activeRoomId}/summarize`, {});
  const box = $("roomSummaryDrawer");
  box.style.display = "block";
  box.innerHTML = `<b>${escapeHTML(res.summary)}</b><ul style="padding-left:18px;margin:6px 0">${(res.key_points || []).map((k) => `<li class="tiny">${escapeHTML(k)}</li>`).join("")}</ul>`;
}

async function makeFlashcardsFromChat() {
  if (!state.activeRoomId) return;
  if (!state.backendOnline) {
    const r = state.rooms.find((x) => x.id === state.activeRoomId);
    const txt = state.messages.map((m) => m.body).filter((b) => b.length > 15).join("\n");
    if (!txt) return notify("Not enough chat messages yet.");
    const created = localBuildSet(txt, r?.topic || "General", `${r?.name || "Circle"} Chat Deck`);
    state.studySets.unshift(created);
    state.activeSetId = created.id;
    saveLocalFallback();
    renderStudySetsUI();
    notify(`Created "${created.title}" (${created.cards.length} cards) from chat!`);
    return;
  }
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

const LOCAL_EXAM_BANK = [
  { id: 901, subject: "Computer Science", difficulty: 1, concept: "Binary Search", q: "What is the worst-case time complexity of binary search on a sorted array?", o: ["O(1)", "O(log n)", "O(n)", "O(n log n)"], correct: 1, explanation: "Binary search halves the remaining search space on each comparison." },
  { id: 902, subject: "Computer Science", difficulty: 2, concept: "Deadlock", q: "How does ordering resource lock acquisition globally prevent deadlock?", o: ["Breaks Mutual Exclusion", "Breaks Hold and Wait", "Breaks Circular Wait", "Enables Preemption"], correct: 2, explanation: "Acquiring locks in strict ascending order makes a cycle of waiting processes impossible." },
  { id: 903, subject: "Computer Science", difficulty: 2, concept: "Third Normal Form (3NF)", q: "Which normal form eliminates transitive dependencies on non-prime attributes?", o: ["1NF", "2NF", "3NF", "UNF"], correct: 2, explanation: "3NF removes non-key attributes that depend on other non-key attributes." },
  { id: 904, subject: "Computer Science", difficulty: 3, concept: "Thrashing", q: "What happens when a process spends more time swapping pages than executing instructions?", o: ["Deadlock", "Thrashing", "Starvation", "Fragmentation"], correct: 1, explanation: "Thrashing occurs when working sets exceed available physical memory frames." },
  { id: 905, subject: "Computer Science", difficulty: 2, concept: "ACID", q: "In ACID transactions, what does Isolation guarantee?", o: ["Committed writes survive crashes", "Concurrent transactions do not corrupt intermediate views", "Tables stay normalized", "Disks are mirrored"], correct: 1, explanation: "Isolation shields concurrent transactions from observing inconsistent partial state." },
  { id: 906, subject: "Biology", difficulty: 1, concept: "Mitochondria", q: "Which organelle is primarily responsible for producing cellular ATP?", o: ["Nucleus", "Mitochondrion", "Ribosome", "Golgi apparatus"], correct: 1, explanation: "Mitochondria generate most cellular ATP via oxidative phosphorylation." },
  { id: 907, subject: "Biology", difficulty: 2, concept: "Mitosis", q: "How many daughter cells does a single mitotic division produce?", o: ["One", "Two", "Three", "Four"], correct: 1, explanation: "Mitosis yields two genetically identical diploid daughter cells." },
  { id: 908, subject: "Mathematics", difficulty: 2, concept: "Eigenvalues", q: "If Av = λv for non-zero vector v, what is λ called?", o: ["Determinant", "Rank", "Eigenvalue", "Trace"], correct: 2, explanation: "An eigenvector v scales by scalar eigenvalue λ under linear map A." },
  { id: 909, subject: "Mathematics", difficulty: 3, concept: "Bayes Theorem", q: "Which theorem updates prior probability after observing new evidence?", o: ["Central Limit Theorem", "Bayes' Theorem", "Rolle's Theorem", "Pigeonhole Principle"], correct: 1, explanation: "Bayes' Theorem computes posterior P(H|E) from likelihood P(E|H) and prior P(H)." }
];

async function startExamSession() {
  clearInterval(state.exam.timerId);
  const mode = $("examMode").value;
  const subj = $("examSubject").value;

  if (!state.backendOnline || !state.authenticated) {
    let qs;
    if (mode === "practice_notes") {
      const set = activeSet();
      if (!set?.cards?.length) return notify("Create a study set first.");
      const poolAns = [...new Set(set.cards.map((c) => c.answer))];
      qs = set.cards.slice(0, 5).map((c, i) => {
        const dist = poolAns.filter((a) => a !== c.answer).slice(0, 3);
        while (dist.length < 3) dist.push(`Unrelated concept (${dist.length + 1})`);
        const opts = [c.answer, ...dist];
        const correctOpt = c.answer;
        opts.sort(() => Math.random() - 0.5);
        return { id: 800 + i, subject: set.subject, difficulty: 2, concept: c.concept, q: c.question, o: opts, correct: opts.indexOf(correctOpt), explanation: c.answer };
      });
    } else {
      const filtered = subj === "All" ? LOCAL_EXAM_BANK : LOCAL_EXAM_BANK.filter((q) => q.subject === subj);
      qs = (filtered.length ? filtered : LOCAL_EXAM_BANK).slice(0, 5);
    }
    state.exam.localMode = true;
    state.exam.localQuestions = qs;
    state.exam.localAnswers = [];
    state.exam.sessionId = "local";
    state.exam.totalQuestions = qs.length;
    state.exam.questionNumber = 1;
    state.exam.currentQ = qs[0];
    state.exam.pickedIdx = null;
    state.exam.expiresAt = Date.now() + 300000;
    state.exam.tabSwitches = 0;
  } else {
    let data;
    if (mode === "practice_notes") {
      const set = activeSet();
      if (!set) return notify("Create a study set first.");
      data = await api("exam/practice-from-notes", { set_id: set.id });
    } else {
      data = await api("exam/start", { subject: subj, mode, duration_sec: 300 });
    }
    state.exam.localMode = false;
    state.exam.sessionId = data.session_id;
    state.exam.totalQuestions = data.total_questions;
    state.exam.questionNumber = data.question_number;
    state.exam.currentQ = data.question;
    state.exam.pickedIdx = null;
    state.exam.expiresAt = Date.parse(data.expires_at);
    state.exam.tabSwitches = 0;
  }

  $("examQuestionView").style.display = "block";
  $("examResultView").style.display = "none";
  $("tabSwitchPill").style.display = "none";
  $("examTimerPill").style.display = "inline-flex";

  state.exam.timerId = setInterval(() => {
    const left = Math.max(0, Math.floor((state.exam.expiresAt - Date.now()) / 1000));
    $("examTimerPill").textContent = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
    if (left <= 0) {
      clearInterval(state.exam.timerId);
      $("nextQ").disabled = true;
      $("quizFeedback").textContent = "Server timer expired — click Start New Session to retry.";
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
  $("qSubjectBadge").textContent = `${q.subject} · DIFFICULTY ${q.difficulty}/3 · ${q.concept}`;
  $("qTitle").textContent = `Question ${state.exam.questionNumber} of ${state.exam.totalQuestions}`;
  $("question").textContent = q.q;
  $("options").innerHTML = q.o.map((opt, idx) =>
    `<button type="button" class="quizopt" onclick="selectExamOpt(${idx})"><b>${String.fromCharCode(65 + idx)}.</b> <span>${escapeHTML(opt)}</span></button>`
  ).join("");
  $("quizFeedback").textContent = state.exam.localMode ? "Standalone local check (start Flask for server timer & ranked XP)." : "Options shuffled server-side.";
  $("nextQ").disabled = true;
}

function selectExamOpt(idx) {
  state.exam.pickedIdx = idx;
  document.querySelectorAll("#options .quizopt").forEach((b, i) => b.classList.toggle("selected", i === idx));
  $("nextQ").disabled = false;
}

async function submitCurrentAnswer() {
  if (state.exam.pickedIdx === null || !state.exam.sessionId) return;
  $("nextQ").disabled = true;

  if (state.exam.localMode) {
    const q = state.exam.currentQ;
    const isCorrect = state.exam.pickedIdx === q.correct;
    state.exam.localAnswers.push({ q, picked: state.exam.pickedIdx, isCorrect, conf: state.exam.currentConf });
    if (state.exam.questionNumber < state.exam.totalQuestions) {
      state.exam.questionNumber += 1;
      state.exam.currentQ = state.exam.localQuestions[state.exam.questionNumber - 1];
      renderCurrentExamQ();
      return;
    }
    clearInterval(state.exam.timerId);
    state.exam.sessionId = null;
    $("examTimerPill").style.display = "none";
    const cal = { true_mastery: 0, illusion: 0, lucky_guess: 0, aware_gap: 0 };
    let score = 0;
    const review = state.exam.localAnswers.map((a) => {
      if (a.isCorrect) score += 1;
      if (a.isCorrect && a.conf === "confident") cal.true_mastery += 1;
      else if (a.isCorrect) cal.lucky_guess += 1;
      else if (a.conf === "confident") cal.illusion += 1;
      else cal.aware_gap += 1;
      const set = activeSet();
      const cNode = set?.concepts?.find((x) => x.name.toLowerCase() === a.q.concept.toLowerCase());
      if (cNode) cNode.mastery_score = a.isCorrect ? Math.min(100, (cNode.mastery_score || 50) + 15) : Math.max(10, (cNode.mastery_score || 50) - 20);
      return { subject: a.q.subject, concept: a.q.concept, question: a.q.q, options: a.q.o, picked: a.picked, correct: a.q.correct, is_correct: a.isCorrect, explanation: a.q.explanation };
    });
    saveLocalFallback();
    renderExamResult({ score, total: review.length, duration_sec: 45, tab_switches: state.exam.tabSwitches, counts_for_leaderboard: false, xp: 0, calibration: cal, review });
    renderLocalStatsFallback();
    return;
  }

  try {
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
  } catch (err) {
    $("nextQ").disabled = false;
    throw err;
  }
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
  if (!state.backendOnline) {
    $("applyTutorDialog").close();
    return notify("Mentor qualification requires 2 verified Flask server exams (>=80%).");
  }
  await api("tutors/apply", { subject, price, availability, bio });
  $("applyTutorDialog").close();
  notify("Application submitted! An Admin can verify it in the Admin panel.");
}

async function openManageSlotsModal() {
  if (!state.backendOnline || !state.authenticated) {
    return notify("Slot management is available with the live Flask backend.");
  }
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
  const sel = $("bookSlotSelect");
  const slot_id = sel.value ? Number(sel.value) : null;
  const slotText = sel.selectedOptions?.[0]?.textContent || "Flexible · 30 min";
  $("bookTutorDialog").close();

  if (!state.backendOnline) {
    if (t.id === state.user.id) return notify("Self-booking is not allowed.");
    const newB = {
      id: Date.now(), student_id: state.user.id, tutor_id: t.id, tutor_name: t.name, student_name: state.user.name,
      topic, slot: slotText, amount: t.price, status: "requested", meet_link: "", reviewed: 0
    };
    state.bookings.unshift(newB);
    if (slot_id && Array.isArray(t.slots)) t.slots = t.slots.filter((s) => s.id !== slot_id);
    saveLocalFallback();
    renderTutors();
    renderBookings();
    notify(`Requested session with ${t.name}. Click "Confirm & Jitsi" to generate meet link!`);
    return;
  }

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
  if (!state.backendOnline) {
    const b = state.bookings.find((x) => x.id === bid);
    if (!b) return;
    b.status = "confirmed";
    b.meet_link = b.meet_link || `https://meet.jit.si/mindmate-${Math.random().toString(36).slice(2, 8)}`;
    saveLocalFallback();
    renderBookings();
    notify(`Session confirmed! Jitsi link: ${b.meet_link}`);
    return;
  }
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
  if (!state.backendOnline) {
    const b = state.bookings.find((x) => x.id === bid);
    const rating = Number($("reviewRating").value);
    if (b) {
      b.status = "completed";
      b.reviewed = 1;
      const tut = state.tutors.find((t) => t.id === b.tutor_id);
      if (tut) {
        const prev = Number(tut.sessions_completed || 0);
        tut.avg_rating = Number((((Number(tut.avg_rating || 0) * prev) + rating) / (prev + 1)).toFixed(1));
        tut.sessions_completed = prev + 1;
      }
      saveLocalFallback();
      renderTutors();
      renderBookings();
    }
    $("rateBookingDialog").close();
    notify("Session completed and mentor rated!");
    return;
  }
  await api(`bookings/${bid}/complete`, { rating: Number($("reviewRating").value), comment: $("reviewComment").value.trim() });
  $("rateBookingDialog").close();
  await loadTutorsAndBookings();
  notify("Session completed and mentor rated!");
}

async function declineBookingDemo(bid) {
  if (!state.backendOnline) {
    const b = state.bookings.find((x) => x.id === bid);
    if (b) {
      b.status = "declined";
      saveLocalFallback();
      renderBookings();
    }
    notify("Session request declined/cancelled.");
    return;
  }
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
  let notifs;
  if (!state.backendOnline || !state.authenticated) {
    notifs = state._localNotifs || [];
    updateNotifBadge(notifs.filter((n) => !n.is_read).length);
  } else {
    const data = await api("notifications");
    notifs = data.notifications || [];
    updateNotifBadge(data.unread_count);
  }
  $("notifList").innerHTML = notifs.length ? notifs.map((n) => `
    <div class="task" style="cursor:pointer;opacity:${n.is_read ? 0.65 : 1}" onclick="jumpNotif(${jsArg(n.link_page)}, ${n.id})">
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
  if (!state.backendOnline) {
    (state._localNotifs || []).forEach((n) => { n.is_read = 1; });
    saveLocalFallback();
    updateNotifBadge(0);
    openNotificationsModal();
    return;
  }
  await api("notifications/read", {});
  updateNotifBadge(0);
  openNotificationsModal();
}

async function jumpNotif(page, nid) {
  $("notifDialog").close();
  if (state.backendOnline) {
    await api("notifications/read", { id: nid }).catch(() => {});
  } else {
    const item = (state._localNotifs || []).find((n) => n.id === nid);
    if (item) item.is_read = 1;
    saveLocalFallback();
  }
  showPage(page || "home");
  loadStatsAndDashboard();
}

/* ---------- Admin Verification Panel ---------- */
async function loadAdminTutors() {
  if (!state.user.is_admin) return;
  const rows = state.backendOnline
    ? await api("admin/tutors")
    : (state._localAdminTutors || []);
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
  if (!state.backendOnline) {
    const t = (state._localAdminTutors || []).find((x) => x.id === uid);
    if (t) {
      t.verified = verified ? 1 : 0;
      if (verified && !state.tutors.some((x) => x.id === uid)) {
        state.tutors.push({ id: t.id, name: t.name, role_title: "Verified Peer Mentor", subjects: t.subjects, bio: t.bio, availability: "Weekends · 5 PM", price: t.price, avg_rating: 0, sessions_completed: 0, slots: [{ id: Date.now(), day_label: "Sunday", time_label: "5:00 PM" }] });
      } else if (!verified) {
        state.tutors = state.tutors.filter((x) => x.id !== uid);
      }
      saveLocalFallback();
      loadAdminTutors();
      renderTutors();
    }
    notify(verified ? "Tutor verified!" : "Tutor verification revoked.");
    return;
  }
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
