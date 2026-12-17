"""Idempotent seeder with realistic student, mentor, faculty, circle, and assessment data."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from werkzeug.security import generate_password_hash

from study_engine import generate_study_artifacts

QUESTIONS_BANK = [
    # Biology (12 questions across difficulty 1, 2, 3)
    ("Biology", 1, "Mitochondria", "Which organelle is primarily responsible for producing cellular ATP?",
     ["Nucleus", "Mitochondrion", "Ribosome", "Golgi apparatus"], 1,
     "Mitochondria generate most cellular ATP via oxidative phosphorylation."),
    ("Biology", 1, "Cell", "What is the basic structural and functional unit of life?",
     ["Atom", "Tissue", "Cell", "Organ"], 2,
     "All living organisms are composed of one or more cells."),
    ("Biology", 1, "DNA", "Which molecule stores hereditary genetic instructions?",
     ["Glucose", "DNA", "ATP", "Lipids"], 1,
     "DNA encodes genetic instructions used in growth, development, and reproduction."),
    ("Biology", 1, "Photosynthesis", "Where does photosynthesis occur inside plant cells?",
     ["Mitochondria", "Nucleus", "Chloroplasts", "Lysosomes"], 2,
     "Chloroplasts capture light energy using chlorophyll to synthesize glucose."),
    ("Biology", 2, "Mitosis", "How many daughter cells does a single mitotic division produce?",
     ["One", "Two", "Three", "Four"], 1,
     "Mitosis yields two genetically identical diploid daughter cells."),
    ("Biology", 2, "Meiosis", "Why does meiosis reduce chromosome number by half?",
     ["To speed up cell repair", "To keep chromosome count constant after fertilization", "To duplicate organelles", "To produce identical clones"], 1,
     "Haploid gametes fuse during fertilization to restore the diploid chromosome number."),
    ("Biology", 2, "Osmosis", "Osmosis specifically describes the movement of which substance across a semipermeable membrane?",
     ["Sodium ions", "Water molecules", "Proteins", "Glucose"], 1,
     "Osmosis is the passive diffusion of water from higher to lower water potential."),
    ("Biology", 2, "Ribosome", "Which cellular structure translates mRNA codons into polypeptide chains?",
     ["Ribosome", "Lysosome", "Vacuole", "Centrosome"], 0,
     "Ribosomes read mRNA sequences and assemble amino acids into proteins."),
    ("Biology", 3, "ATP", "During aerobic respiration, which stage yields the largest share of ATP?",
     ["Glycolysis", "Krebs cycle", "Electron transport chain & chemiosmosis", "Fermentation"], 2,
     "Oxidative phosphorylation along the inner mitochondrial membrane produces ~28–34 ATP per glucose."),
    ("Biology", 3, "Enzyme", "How does a competitive inhibitor alter enzyme kinetics?",
     ["Lowers Vmax permanently", "Increases apparent Km without changing Vmax", "Destroys active site covalent bonds", "Increases substrate concentration"], 1,
     "Competitive inhibitors compete at the active site; high substrate levels can still reach Vmax."),
    ("Biology", 3, "Photosynthesis", "In the light-independent Calvin cycle, which molecule fixes CO2?",
     ["NADH", "RuBisCO", "Pyruvate", "Cytochrome c"], 1,
     "RuBisCO catalyzes carbon fixation by attaching CO2 to RuBP."),
    ("Biology", 3, "DNA", "Why is the lagging strand synthesized discontinuously as Okazaki fragments?",
     ["DNA polymerase only adds nucleotides 5' to 3'", "Helicase moves backwards", "RNA primer blocks replication", "DNA ligase lacks ATP"], 0,
     "DNA polymerase can only extend in the 5'→3' direction, forcing retrograde fragment synthesis on the lagging strand."),

    # Computer Science (12 questions across difficulty 1, 2, 3)
    ("Computer Science", 1, "Binary Search", "What is the worst-case time complexity of binary search on a sorted array?",
     ["O(1)", "O(log n)", "O(n)", "O(n log n)"], 1,
     "Binary search halves the remaining search space on each comparison."),
    ("Computer Science", 1, "BFS", "Which data structure backs Breadth-First Search (BFS) traversal?",
     ["Stack", "Queue", "Min-Heap", "Trie"], 1,
     "BFS explores neighbors level-by-level using a FIFO queue."),
    ("Computer Science", 1, "HTTP", "Which HTTP status code indicates a resource conflict such as duplicate email?",
     ["400", "401", "404", "409"], 3,
     "HTTP 409 Conflict signals a request clashes with current server state."),
    ("Computer Science", 1, "SQL", "Which SQL keyword removes duplicate rows from a SELECT result?",
     ["UNIQUE", "DISTINCT", "GROUP", "FILTER"], 1,
     "SELECT DISTINCT eliminates duplicate rows in query output."),
    ("Computer Science", 2, "Third Normal Form (3NF)", "Which normal form eliminates transitive dependencies on non-prime attributes?",
     ["1NF", "2NF", "3NF", "UNF"], 2,
     "Third Normal Form removes non-key attributes that depend on other non-key attributes."),
    ("Computer Science", 2, "Deadlock", "Which condition is NOT one of Coffman's four deadlock conditions?",
     ["Mutual Exclusion", "Hold and Wait", "Preemption Allowed", "Circular Wait"], 2,
     "Deadlock requires No Preemption; allowing preemption prevents deadlock."),
    ("Computer Science", 2, "ACID", "In ACID transactions, what does Isolation guarantee?",
     ["Committed writes survive crashes", "Concurrent transactions do not corrupt each other's intermediate view", "Tables stay normalized", "Disks are mirrored"], 1,
     "Isolation prevents concurrent transactions from observing inconsistent partial updates."),
    ("Computer Science", 2, "B-Tree Indexing", "Why do relational databases favor B+ Trees over binary search trees for disk indexes?",
     ["High branching factor minimizes disk I/O depth", "B+ Trees avoid sorting keys", "BSTs cannot store integers", "B+ Trees require O(n) space per key"], 0,
     "Wide page-sized nodes keep tree height tiny (3–4 levels for millions of rows)."),
    ("Computer Science", 3, "Deadlock", "How does ordering resource lock acquisition globally prevent deadlock?",
     ["Breaks Mutual Exclusion", "Breaks Hold and Wait", "Breaks Circular Wait", "Enables Preemption"], 2,
     "Acquiring locks strictly in ascending order makes a cycle of waiting processes impossible."),
    ("Computer Science", 3, "Hashing", "Under open addressing with linear probing, what degrades lookup speed as load factor nears 1?",
     ["Primary clustering", "Tree imbalance", "Stack overflow", "Deadlock"], 0,
     "Consecutive occupied slots merge into long runs (primary clustering), stretching probe sequences."),
    ("Computer Science", 3, "Paging", "What happens when a process spends more time swapping pages than executing instructions?",
     ["Deadlock", "Thrashing", "Starvation", "Fragmentation"], 1,
     "Thrashing occurs when working sets exceed available physical frames."),
    ("Computer Science", 3, "CAP Theorem", "During a network partition in a distributed store, CAP forces a trade-off between:",
     ["Consistency and Availability", "Latency and Bandwidth", "Sharding and Replication", "Normalization and Indexing"], 0,
     "When partitions happen, a distributed system must choose Consistency (CP) or Availability (AP)."),

    # Mathematics (12 questions across difficulty 1, 2, 3)
    ("Mathematics", 1, "Derivatives", "What is the derivative of sin(x) with respect to x?",
     ["-cos(x)", "cos(x)", "tan(x)", "-sin(x)"], 1,
     "The rate of change of sin(x) is cos(x)."),
    ("Mathematics", 1, "Probability", "For a fair 6-sided die, what is the probability of rolling an even number?",
     ["1/6", "1/3", "1/2", "2/3"], 2,
     "Three outcomes {2, 4, 6} out of six are even, giving 3/6 = 1/2."),
    ("Mathematics", 1, "Matrices", "What is the determinant of the 2x2 identity matrix?",
     ["0", "1", "2", "-1"], 1,
     "For [[1,0],[0,1]], ad - bc = 1*1 - 0*0 = 1."),
    ("Mathematics", 1, "Logarithms", "What is the value of log2(32)?",
     ["4", "5", "6", "8"], 1,
     "Since 2^5 = 32, log2(32) = 5."),
    ("Mathematics", 2, "Derivatives", "Using the chain rule, what is d/dx [ln(3x + 1)]?",
     ["1/(3x+1)", "3/(3x+1)", "3ln(3x+1)", "1/3"], 1,
     "Multiply the outer derivative 1/(3x+1) by the inner derivative 3."),
    ("Mathematics", 2, "Eigenvalues", "If Av = λv for non-zero vector v, what is λ called?",
     ["Determinant", "Rank", "Eigenvalue", "Trace"], 2,
     "An eigenvector v scales by scalar eigenvalue λ under linear map A."),
    ("Mathematics", 2, "Combinatorics", "How many ways can 3 students be chosen from a group of 5 (order ignored)?",
     ["10", "15", "20", "60"], 0,
     "5 choose 3 = 5! / (3! 2!) = 10."),
    ("Mathematics", 2, "Integrals", "What is the definite integral of 2x from x = 0 to x = 3?",
     ["3", "6", "9", "12"], 2,
     "Antiderivative is x^2; evaluating 3^2 - 0^2 gives 9."),
    ("Mathematics", 3, "Bayes Theorem", "Which theorem updates prior probability after observing new evidence?",
     ["Central Limit Theorem", "Bayes' Theorem", "Rolle's Theorem", "Pigeonhole Principle"], 1,
     "Bayes' Theorem computes posterior P(H|E) from likelihood P(E|H) and prior P(H)."),
    ("Mathematics", 3, "Matrices", "When is an n×n square matrix invertible?",
     ["Determinant equals 0", "Determinant is non-zero", "All entries are positive", "Trace equals zero"], 1,
     "A square matrix has an inverse if and only if its determinant is non-zero (full rank)."),
    ("Mathematics", 3, "Limits", "What is lim(x->0) of sin(x)/x (in radians)?",
     ["0", "1", "Infinity", "Does not exist"], 1,
     "By squeeze theorem or L'Hôpital's rule, sin(x)/x approaches 1 as x approaches 0."),
    ("Mathematics", 3, "Variance", "If every value in a dataset is multiplied by 3, how does its variance change?",
     ["Multiplied by 3", "Multiplied by 6", "Multiplied by 9", "Unchanged"], 2,
     "Variance scales quadratically: Var(3X) = 3^2 Var(X) = 9 Var(X)."),
]

ACHIEVEMENTS_CATALOG = [
    ("first_100_cards", "Century Deck", "Created or reviewed 100+ flashcards across your sets", "100+ cards"),
    ("streak_7", "7-Day Rhythm", "Maintained 7 consecutive days of learning activity", "7-day streak"),
    ("top_10", "Commons Top 10", "Ranked in the top 10 by verified exam points", "Top 10 rank"),
    ("helpful_teammate", "Helpful Teammate", "Received 5+ helpful endorsements in Study Circles", "5+ endorsements"),
    ("feynman_speaker", "Feynman Clarifier", "Explained a concept cleanly in Teach-Back mode", "1+ explain-back"),
    ("deep_focus", "Unhurried Mind", "Logged 60+ minutes of deep Pomodoro focus", "60+ focus min"),
]


def seed_database(conn: sqlite3.Connection) -> None:
    """Idempotently populate realistic learners, mentors, faculty admin, circles, polls, and history."""
    for code, title, desc, hint in ACHIEVEMENTS_CATALOG:
        conn.execute(
            "INSERT OR IGNORE INTO achievements(code, title, description, rule_hint) VALUES(?,?,?,?)",
            (code, title, desc, hint),
        )

    if not conn.execute("SELECT 1 FROM questions LIMIT 1").fetchone():
        for subj, diff, concept, body, opts, corr, expl in QUESTIONS_BANK:
            conn.execute(
                "INSERT INTO questions(subject, difficulty, concept, body, options, correct, explanation) "
                "VALUES(?,?,?,?,?,?,?)",
                (subj, diff, concept, body, json.dumps(opts), corr, expl),
            )

    if not conn.execute("SELECT 1 FROM users LIMIT 1").fetchone():
        student_pw = generate_password_hash("mindmate123")
        admin_pw = generate_password_hash("admin12345")
        users = [
            ("Aarav Chatterjee", "aarav.chatterjee@mindmate.edu", student_pw, "MCA Sem 3 · Techno India Univ", 0, "English", 0, 620, 7, 170),
            ("Riya Kapoor", "riya.kapoor@mindmate.edu", student_pw, "M.Sc. Mathematics · Proof Coach", 0, "English", 0, 1480, 19, 340),
            ("Arjun Shah", "arjun.shah@mindmate.edu", student_pw, "Final Yr MCA · Systems & SQL", 0, "English", 0, 1340, 16, 295),
            ("Priya Mehta", "priya.mehta@mindmate.edu", student_pw, "M.Sc. Biotech · Genetics Fellow", 0, "English", 0, 1190, 13, 250),
            ("Dr. Debashis Roy", "debashis.roy@mindmate.edu", admin_pw, "Faculty Coordinator · MCA Dept", 1, "English", 0, 240, 4, 80),
            ("Kabir Sen", "kabir.sen@mindmate.edu", student_pw, "MCA Sem 2 · OS & Memory", 0, "English", 0, 740, 5, 135),
            ("Sneha Mukherjee", "sneha.mukherjee@mindmate.edu", student_pw, "MCA Sem 4 · Algorithms & Python", 0, "English", 0, 1210, 12, 265),
        ]
        uids = []
        for u in users:
            cur = conn.execute(
                "INSERT INTO users(name, email, password_hash, role_title, is_admin, language, calm_mode, total_xp, helpful_count, focus_minutes) "
                "VALUES(?,?,?,?,?,?,?,?,?,?)",
                u,
            )
            uids.append(cur.lastrowid)

        aarav_id, riya_id, arjun_id, priya_id, admin_id, kabir_id, sneha_id = uids
        today = datetime.now(timezone.utc).date()

        # Verified mentors & pending applicant meet >=80% on 2 exams in their subject
        mentor_exams = [
            (riya_id, "Mathematics", 5, 5, 2), (riya_id, "Mathematics", 5, 5, 1),
            (arjun_id, "Computer Science", 5, 5, 3), (arjun_id, "Computer Science", 4, 5, 1),
            (priya_id, "Biology", 5, 5, 2), (priya_id, "Biology", 4, 5, 1),
            (sneha_id, "Computer Science", 5, 5, 2), (sneha_id, "Computer Science", 4, 5, 1),
            (kabir_id, "Computer Science", 4, 5, 2), (kabir_id, "Computer Science", 5, 5, 1),
        ]
        for uid, subj, sc, tot, days_ago in mentor_exams:
            conn.execute(
                "INSERT INTO attempts(user_id, subject, mode, score, total, duration_sec, counts_for_leaderboard, taken_on) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (uid, subj, "adaptive", sc, tot, 118, 1, (today - timedelta(days=days_ago)).isoformat()),
            )

        tutors = [
            (arjun_id, "Computer Science · Deadlock · 3NF · SQL Indexing",
             "Interned on PostgreSQL query optimization. Breaks down OS concurrency, Coffman deadlocks, and normalization step-by-step.",
             "Tue–Sat · 7:00 PM – 9:30 PM", 250, 1, today.isoformat()),
            (riya_id, "Mathematics · Calculus · Linear Algebra · Probability",
             "Visual-first proof coach. Helps learners master eigenvalues, Bayes' theorem, and multivariable calculus intuitively.",
             "Mon–Fri · 6:00 PM – 8:30 PM", 350, 1, today.isoformat()),
            (priya_id, "Biology · Cell Respiration · Mitosis · DNA Replication",
             "Turns dense biochemical pathways and genetics chapters into simple mental models and active-recall cues.",
             "Wed, Sat, Sun · 11:00 AM – 4:00 PM", 300, 1, today.isoformat()),
            (sneha_id, "Computer Science · Hashing · BFS · Dynamic Programming",
             "Campus placement mentor focusing on time-complexity intuition, graph traversals, and hash collision strategies.",
             "Mon, Thu, Sun · 8:00 PM – 10:00 PM", 280, 1, today.isoformat()),
            (kabir_id, "Computer Science · Paging · Virtual Memory",
             "MCA Sem 2 topper awaiting Faculty Coordinator approval to mentor juniors on OS memory management.",
             "Weekends · 5:00 PM – 8:00 PM", 200, 0, None),
        ]
        for t in tutors:
            conn.execute(
                "INSERT INTO tutor_profiles(user_id, subjects, bio, availability, price, verified, verified_at) VALUES(?,?,?,?,?,?,?)",
                t,
            )

        for tid, slots in [
            (arjun_id, [("Thursday", "7:30 PM"), ("Saturday", "11:00 AM"), ("Sunday", "5:00 PM")]),
            (riya_id, [("Friday", "6:30 PM"), ("Monday", "7:00 PM")]),
            (priya_id, [("Saturday", "11:30 AM"), ("Sunday", "3:00 PM")]),
            (sneha_id, [("Sunday", "8:00 PM")]),
        ]:
            for day_l, time_l in slots:
                conn.execute("INSERT INTO tutor_slots(tutor_id, day_label, time_label) VALUES(?,?,?)", (tid, day_l, time_l))

        # Seed realistic completed + confirmed + requested bookings & student reviews
        done1 = conn.execute(
            "INSERT INTO bookings(tutor_id, student_id, topic, slot, amount, order_id, meet_link, status) VALUES(?,?,?,?,?,?,?,?)",
            (arjun_id, aarav_id, "Third Normal Form & Boyce-Codd NF", "Last Tuesday · 7:30 PM", 250, "order_real_101", "https://meet.jit.si/mindmate-aarav-3nf", "completed"),
        ).lastrowid
        conn.execute(
            "INSERT INTO tutor_reviews(booking_id, tutor_id, student_id, rating, comment) VALUES(?,?,?,?,?)",
            (done1, arjun_id, aarav_id, 5, "Arjun walked through real table anomalies and made 3NF crystal clear in 25 minutes."),
        )

        done2 = conn.execute(
            "INSERT INTO bookings(tutor_id, student_id, topic, slot, amount, order_id, meet_link, status) VALUES(?,?,?,?,?,?,?,?)",
            (arjun_id, kabir_id, "B+ Tree Disk Page Splitting", "Last Sunday · 5:00 PM", 250, "order_real_102", "https://meet.jit.si/mindmate-kabir-btree", "completed"),
        ).lastrowid
        conn.execute(
            "INSERT INTO tutor_reviews(booking_id, tutor_id, student_id, rating, comment) VALUES(?,?,?,?,?)",
            (done2, arjun_id, kabir_id, 5, "Super patient explanation of leaf splits and fan-out calculations."),
        )

        done3 = conn.execute(
            "INSERT INTO bookings(tutor_id, student_id, topic, slot, amount, order_id, meet_link, status) VALUES(?,?,?,?,?,?,?,?)",
            (riya_id, kabir_id, "Eigenvalues & Diagonalization", "Last Friday · 6:30 PM", 350, "order_real_103", "https://meet.jit.si/mindmate-kabir-eigen", "completed"),
        ).lastrowid
        conn.execute(
            "INSERT INTO tutor_reviews(booking_id, tutor_id, student_id, rating, comment) VALUES(?,?,?,?,?)",
            (done3, riya_id, kabir_id, 5, "Best visual explanation of geometric scaling along eigenvectors."),
        )

        done4 = conn.execute(
            "INSERT INTO bookings(tutor_id, student_id, topic, slot, amount, order_id, meet_link, status) VALUES(?,?,?,?,?,?,?,?)",
            (priya_id, sneha_id, "Mitochondrial Chemiosmosis", "Last Saturday · 11:30 AM", 300, "order_real_104", "https://meet.jit.si/mindmate-sneha-atp", "completed"),
        ).lastrowid
        conn.execute(
            "INSERT INTO tutor_reviews(booking_id, tutor_id, student_id, rating, comment) VALUES(?,?,?,?,?)",
            (done4, priya_id, sneha_id, 5, "Great flowcharts — ATP synthase clicked immediately."),
        )

        # Active upcoming confirmed session for Aarav with Arjun
        conn.execute(
            "INSERT INTO bookings(tutor_id, student_id, topic, slot, amount, order_id, meet_link, status) VALUES(?,?,?,?,?,?,?,?)",
            (arjun_id, aarav_id, "Deadlock Prevention & Resource Ordering", "Thursday · 7:30 PM", 250, "order_real_105", "https://meet.jit.si/mindmate-aarav-deadlock", "confirmed"),
        )
        # Pending request from Aarav to Riya
        conn.execute(
            "INSERT INTO bookings(tutor_id, student_id, topic, slot, amount, status) VALUES(?,?,?,?,?,?)",
            (riya_id, aarav_id, "Bayes' Theorem Conditional Probability", "Friday · 6:30 PM", 350, "requested"),
        )

        # Study Sets for Aarav Chatterjee
        cs_notes = (
            "Deadlock occurs when processes wait forever due to mutual exclusion, hold and wait, no preemption, and circular wait.\n"
            "Third Normal Form (3NF): A relation is in 2NF and has no transitive functional dependencies.\n"
            "Binary Search is an algorithm that locates a target in a sorted array in O(log n) time.\n"
            "B-Tree Indexing speeds up range queries by keeping keys sorted in balanced disk pages.\n"
            "ACID properties guarantee Atomicity, Consistency, Isolation, and Durability in transactions.\n"
            "Paging divides memory into fixed-size frames to eliminate external fragmentation.\n"
            "Thrashing happens when a system spends more time swapping pages than executing instructions.\n"
            "Hashing maps keys into buckets for O(1) average lookup speed."
        )
        bio_notes = (
            "Mitochondria: Organelle that produces ATP through cellular respiration.\n"
            "Photosynthesis is the process by which green plants convert light energy into chemical energy in chloroplasts.\n"
            "DNA stores hereditary genetic instructions used in growth, development, and reproduction.\n"
            "Mitosis produces two genetically identical daughter cells for tissue growth and repair.\n"
            "Meiosis reduces chromosome number by half to produce four genetically unique gametes.\n"
            "Osmosis is the passive movement of water molecules across a semipermeable membrane.\n"
            "Ribosome translates mRNA sequences into polypeptide chains.\n"
            "Enzyme catalysts lower activation energy to accelerate biochemical reactions."
        )
        math_notes = (
            "Eigenvalues: Scalar λ such that linear transformation Av equals λv for eigenvector v.\n"
            "Bayes Theorem updates prior probability P(H) after observing evidence E via P(H|E).\n"
            "Matrices are invertible if and only if their determinant is non-zero.\n"
            "Derivatives measure instantaneous rate of change of a function with respect to a variable.\n"
            "Integrals compute accumulated area or total change over an interval.\n"
            "Variance measures expected squared deviation from the mean and scales by k^2.\n"
            "Limits: Value that a function approaches as the input approaches some point.\n"
            "Probability quantifies how likely an event is between 0 and 1."
        )

        for subj, title, notes in [
            ("Computer Science", "OS Concurrency & DBMS Core", cs_notes),
            ("Biology", "Cell Energetics & Genetics", bio_notes),
            ("Mathematics", "Linear Algebra & Probability", math_notes),
        ]:
            art = generate_study_artifacts(notes, subject=subj)
            sid = conn.execute(
                "INSERT INTO study_sets(user_id, title, subject, language, source_notes, summary_json) VALUES(?,?,?,?,?,?)",
                (aarav_id, title, subj, "English", notes, json.dumps(art["summary"])),
            ).lastrowid

            concept_id_map: dict[str, int] = {}
            for c_obj in art["concepts"]:
                cname = c_obj["name"]
                init_mastery = 0.0 if any(w in cname.lower() for w in ("deadlock", "mitosis", "thrashing")) else 78.0
                cid = conn.execute(
                    "INSERT INTO concepts(set_id, name, summary, mastery_score) VALUES(?,?,?,?)",
                    (sid, cname, c_obj["summary"], init_mastery),
                ).lastrowid
                concept_id_map[cname.lower()] = cid

            for edge in art["edges"]:
                s_id = concept_id_map.get(edge["source"].lower())
                t_id = concept_id_map.get(edge["target"].lower())
                if s_id and t_id and s_id != t_id:
                    conn.execute(
                        "INSERT INTO concept_edges(set_id, source_concept_id, target_concept_id, relation) VALUES(?,?,?,?)",
                        (sid, s_id, t_id, edge.get("relation", "relates_to")),
                    )

            for card in art["cards"]:
                cid_link = concept_id_map.get(card["concept"].lower())
                is_weak = any(w in card["concept"].lower() for w in ("deadlock", "mitosis", "thrashing"))
                interval = 0 if is_weak else 24
                mastered = 0 if is_weak else 1
                due_on = today.isoformat() if is_weak else (today + timedelta(days=24)).isoformat()
                reviewed_on = None if is_weak else (today - timedelta(days=1)).isoformat()
                conn.execute(
                    "INSERT INTO flashcards(set_id, concept_id, concept, question, answer, card_type, mastered, ease, interval_days, reps, last_rating, due_on, last_reviewed_on) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (sid, cid_link, card["concept"], card["question"], card["answer"], card["card_type"],
                     mastered, 2.5, interval, 0 if is_weak else 4, None if is_weak else "good", due_on, reviewed_on),
                )

        conn.execute(
            "UPDATE questions SET concept_id = (SELECT id FROM concepts WHERE LOWER(concepts.name) = LOWER(questions.concept) LIMIT 1)"
        )

        # Aarav's real multi-subject exam attempts & Feynman log
        att_cs = conn.execute(
            "INSERT INTO attempts(user_id, subject, mode, score, total, duration_sec, counts_for_leaderboard, taken_on) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (aarav_id, "Computer Science", "adaptive", 3, 5, 142, 1, today.isoformat()),
        ).lastrowid
        for concept, ok in [("Binary Search", 1), ("Third Normal Form (3NF)", 1), ("ACID", 1), ("Deadlock", 0), ("Thrashing", 0)]:
            conn.execute(
                "INSERT INTO attempt_concept_stats(attempt_id, user_id, concept, subject, is_correct) VALUES(?,?,?,?,?)",
                (att_cs, aarav_id, concept, "Computer Science", ok),
            )

        att_math = conn.execute(
            "INSERT INTO attempts(user_id, subject, mode, score, total, duration_sec, counts_for_leaderboard, taken_on) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (aarav_id, "Mathematics", "adaptive", 4, 5, 155, 1, (today - timedelta(days=2)).isoformat()),
        ).lastrowid
        for concept, ok in [("Derivatives", 1), ("Matrices", 1), ("Eigenvalues", 1), ("Probability", 1), ("Bayes Theorem", 0)]:
            conn.execute(
                "INSERT INTO attempt_concept_stats(attempt_id, user_id, concept, subject, is_correct) VALUES(?,?,?,?,?)",
                (att_math, aarav_id, concept, "Mathematics", ok),
            )

        conn.execute(
            "INSERT INTO feynman_logs(user_id, set_id, concept, explanation, clarity_score, correct_points_json, gaps_json, follow_up_question, feedback) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (aarav_id, 1, "Binary Search",
             "Think of binary search like opening a physical dictionary right in the middle and discarding the half that cannot contain your word.",
             86, json.dumps(["Captured halving the sorted search space", "Clear everyday dictionary analogy"]),
             json.dumps([]), "What precondition must the array satisfy before binary search works?",
             "Crystal clear explanation with a strong analogy."),
        )

        # Study Circles with realistic multi-peer chats, code blocks, and live polls
        rooms = [
            (arjun_id, "Systems & DBMS Circle", "Computer Science", "OS Deadlocks, SQL 3NF normalization & B+ Tree index tuning.", "socratic", 1),
            (priya_id, "Cell Biology & Genetics Lab", "Biology", "Cellular respiration, mitosis vs meiosis & enzyme kinetics.", "normal", 0),
            (riya_id, "Applied Math & Linear Algebra", "Mathematics", "Eigenvalues, Bayes' theorem & matrix invertibility.", "socratic", 1),
            (sneha_id, "MCA Placement & DSA Sprint", "Computer Science", "Quiet Pomodoro sprints, hashing & graph traversal practice.", "normal", 1),
        ]
        rids = []
        for r in rooms:
            rids.append(conn.execute(
                "INSERT INTO rooms(owner_id, name, topic, description, mode, focus_active) VALUES(?,?,?,?,?,?)", r
            ).lastrowid)
        for rid in rids:
            for uid in uids:
                conn.execute("INSERT OR IGNORE INTO room_members(room_id, user_id) VALUES(?,?)", (rid, uid))

        seed_msgs = [
            (rids[0], aarav_id, "chat", "I keep mixing up Hold & Wait vs Circular Wait when proving deadlock prevention. Any quick example?", "", 2, 0),
            (rids[0], arjun_id, "chat", "3NF quick check: every non-key column must depend on the key, the whole key, and nothing but the key.\n```sql\n-- Avoid transitive dependency\nCREATE TABLE dept(dept_id INT PRIMARY KEY, dept_name TEXT);\n```", "", 5, 1),
            (rids[0], sneha_id, "chat", "For deadlock prevention, sorting lock IDs (`lock(min(a,b))` then `lock(max(a,b))`) breaks Circular Wait because cycles become impossible.", "", 4, 1),
            (rids[0], None, "ai", "Socratic prompt: If a thread grabs all locks upfront before running, which of the four Coffman conditions did it break?", "Grabbing all locks upfront eliminates Hold and Wait, since no thread holds partial resources while waiting for more.", 2, 0),
            (rids[1], priya_id, "chat", "Think of mitosis as photocopying one manual for tissue repair, and meiosis as shuffling two decks to create genetic variation.", "", 4, 1),
            (rids[1], aarav_id, "chat", "That analogy actually makes crossing-over in Prophase I way easier to remember!", "", 1, 0),
            (rids[2], riya_id, "chat", "Starting a 25-minute calm sprint on Matrix Rank and Eigenvalues. Drop your target topic below.", "", 3, 0),
            (rids[3], sneha_id, "chat", "Quick complexity check: BFS uses `O(V + E)` time with a FIFO queue.", "", 3, 1),
        ]
        for m in seed_msgs:
            conn.execute(
                "INSERT INTO messages(room_id, user_id, msg_type, body, hidden_answer, helpful_count, pinned) VALUES(?,?,?,?,?,?,?)", m
            )

        # Active Concept Poll inside Systems & DBMS Circle
        poll1 = conn.execute(
            "INSERT INTO room_polls(room_id, user_id, question, options_json) VALUES(?,?,?,?)",
            (rids[0], arjun_id, "Which Coffman condition does global lock ordering eliminate?",
             json.dumps(["Mutual Exclusion", "Hold and Wait", "Circular Wait", "No Preemption"])),
        ).lastrowid
        for voter, opt in [(arjun_id, 2), (sneha_id, 2), (kabir_id, 2), (priya_id, 1)]:
            conn.execute("INSERT INTO room_poll_votes(poll_id, user_id, option_idx) VALUES(?,?,?)", (poll1, voter, opt))

        # Active Concept Poll inside Biology Lab
        poll2 = conn.execute(
            "INSERT INTO room_polls(room_id, user_id, question, options_json) VALUES(?,?,?,?)",
            (rids[1], priya_id, "How many haploid cells result from one complete meiotic division?",
             json.dumps(["Two diploid", "Two haploid", "Four haploid", "Four diploid"])),
        ).lastrowid
        for voter, opt in [(priya_id, 2), (aarav_id, 2)]:
            conn.execute("INSERT INTO room_poll_votes(poll_id, user_id, option_idx) VALUES(?,?,?)", (poll2, voter, opt))

        # Realistic focus logs across past 10 days for Aarav
        for offset, mins, lbl in [
            (0, 25, "Deadlock Prevention Review"),
            (1, 50, "DBMS 3NF Practice"),
            (2, 35, "Eigenvalues & Bayes"),
            (3, 25, "Cell Respiration Cards"),
            (5, 35, "Binary Search Teach-Back"),
        ]:
            conn.execute(
                "INSERT INTO focus_logs(user_id, room_id, minutes, label, logged_on) VALUES(?,?,?,?,?)",
                (aarav_id, rids[0], mins, lbl, (today - timedelta(days=offset)).isoformat()),
            )

        # Realistic notifications for Aarav
        notifs = [
            (aarav_id, "booking", "Session Confirmed with Arjun Shah", "Thursday 7:30 PM — Deadlock Prevention Jitsi link is ready.", "tutors", 0),
            (aarav_id, "xp", "+25 XP Helpful Endorsement", "Priya Mehta endorsed your note on Meiosis crossing-over.", "rooms", 0),
            (aarav_id, "achievement", "Milestone: Unhurried Mind", "You logged 170 deep focus minutes across your study rhythm!", "progress", 1),
        ]
        for n in notifs:
            conn.execute(
                "INSERT INTO notifications(user_id, kind, title, body, link_page, is_read) VALUES(?,?,?,?,?,?)", n
            )

    conn.commit()


if __name__ == "__main__":
    base = Path(__file__).resolve().parent
    db_path = base / "mindmate.db"
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript((base / "schema.sql").read_text(encoding="utf-8"))
    seed_database(conn)
    conn.close()
    print(f"Seeded {db_path} successfully.")
