"""MindMate study engine: Gemini + deterministic fallbacks for cards, maps, SM-2, Feynman, OCR."""

from __future__ import annotations

import io
import json
import math
import re
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

STOPWORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "in", "on", "at", "to", "for", "of", "by", "with", "from", "as", "into",
    "and", "or", "but", "if", "then", "that", "this", "these", "those", "it",
    "its", "they", "their", "which", "who", "whom", "what", "when", "where",
    "how", "why", "can", "could", "will", "would", "should", "may", "might",
    "has", "have", "had", "do", "does", "did", "not", "no", "such", "more",
    "most", "some", "many", "each", "every", "other", "than", "also", "very",
    "through", "between", "during", "within", "about", "over", "under", "using",
    "produces", "produce", "produced", "converts", "convert", "converted",
    "stores", "store", "stored", "requires", "require", "required",
    "keeps", "keep", "kept", "speeds", "speed", "used", "use", "uses",
    "makes", "make", "made", "allows", "allow", "allowed", "reduces", "reduce",
    "halves", "half", "process", "called", "known", "given", "gives", "takes",
    "wait", "waits", "waiting", "happens", "happen", "maps", "map", "divides",
    "occurs", "occur", "energy", "growth", "change", "area", "organelle",
    "scalar", "transformation", "instantaneous", "system", "rate", "interval",
    "value", "values", "array", "number", "numbers", "molecule", "molecules",
    "speeds", "lowers", "updates", "measures", "computes", "guarantees",
    "properties", "catalysts", "concept", "time", "space", "half", "four",
}


def _clean_sentences(notes: str) -> list[str]:
    raw_parts = re.split(r"(?<=[.!?])\s+|\n+", notes.strip())
    cleaned: list[str] = []
    for part in raw_parts:
        line = re.sub(r"^[\s•\-*0-9.)]+", "", part).strip()
        if len(line) >= 16:
            cleaned.append(line)
    if not cleaned and notes.strip():
        cleaned.append(notes.strip())
    return cleaned


def _clean_json_text(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE | re.DOTALL).strip()
    return text


def _extract_key_terms(notes: str, limit: int = 14) -> list[str]:
    freq: dict[str, int] = {}
    display_map: dict[str, str] = {}

    for match in re.finditer(
        r"(?:^|\n|\.\s+)([A-Z][A-Za-z0-9\-/() ]{1,36}?)(?:\s*[:\-–]|\s+(?:is|are|refers to|means|stores|converts|produces|occurs|happens|maps|divides|reduces|translates|lowers|measures|computes|updates|guarantees)\b)",
        notes,
    ):
        phrase = match.group(1).strip()
        low = phrase.lower()
        if low not in STOPWORDS and not low.endswith("ly") and 1 <= len(phrase.split()) <= 4:
            freq[low] = freq.get(low, 0) + 6
            display_map.setdefault(low, phrase)

    for token in re.findall(r"\b[A-Za-z][A-Za-z0-9\-]{2,}\b", notes):
        low = token.lower()
        if low in STOPWORDS or low.isdigit() or low.endswith("ly"):
            continue
        if token[0].isupper():
            freq[low] = freq.get(low, 0) + 3
            display_map.setdefault(low, token)

    ranked = sorted(freq.items(), key=lambda item: (-item[1], -len(item[0]), item[0]))
    return [display_map[k] for k, _ in ranked[:limit]]


def _sentence_to_card(sentence: str, terms: list[str], idx: int) -> dict[str, str]:
    m_colon = re.match(r"^([A-Za-z0-9 \-_/()]{2,48}?)\s*[:\-–]\s+(.+)$", sentence)
    if m_colon:
        term = m_colon.group(1).strip()
        defn = m_colon.group(2).strip()
        return {
            "concept": term,
            "question": f"What is {term}?",
            "answer": defn,
            "card_type": "definition",
        }

    m_def = re.match(
        r"^([A-Za-z0-9 \-_/()]{2,48}?)\s+(is|are|refers to|means|represents|acts as|occurs|occur|happens|happen|maps|map|divides|divide|reduces|reduce|translates|translate|lowers|lower|stores|store|produces|produce|measures|measure|computes|compute|updates|update|guarantees|guarantee|speeds up)\s+(.+)$",
        sentence,
        re.IGNORECASE,
    )
    if m_def and len(m_def.group(1).split()) <= 4:
        raw_term = m_def.group(1).strip()
        # Trim trailing generic nouns like "ACID properties" or "Enzyme catalysts" -> first capitalized anchor when clearer
        words = raw_term.split()
        if len(words) == 2 and words[1].lower() in STOPWORDS:
            raw_term = words[0]
        verb = m_def.group(2).lower()
        rest = m_def.group(3).strip()
        q_prefix = "What are" if verb == "are" else "What is"
        if verb in {"is", "are", "refers to", "means", "represents", "acts as"}:
            return {
                "concept": raw_term,
                "question": f"{q_prefix} {raw_term}?",
                "answer": f"{raw_term} {verb} {rest}",
                "card_type": "definition",
            }
        return {
            "concept": raw_term,
            "question": f"How does {raw_term} work?",
            "answer": sentence,
            "card_type": "concept",
        }

    matched_term = next((t for t in terms if re.search(rf"\b{re.escape(t)}\b", sentence, re.I)), None)
    if matched_term and len(sentence) <= 220:
        cloze_q = re.sub(rf"\b{re.escape(matched_term)}\b", "______", sentence, count=1, flags=re.I)
        return {
            "concept": matched_term,
            "question": f"Fill the concept gap: {cloze_q}",
            "answer": f"{matched_term} — {sentence}",
            "card_type": "cloze",
        }

    first_word = re.match(r"^([A-Z][A-Za-z0-9\-]{2,})", sentence)
    concept = matched_term or (first_word.group(1) if first_word else f"Concept {idx}")
    return {
        "concept": concept,
        "question": f"Explain the core mechanism around {concept}.",
        "answer": sentence,
        "card_type": "concept",
    }


def _build_concepts_and_edges(
    sentences: list[str],
    cards: list[dict[str, Any]],
    terms: list[str],
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """Return 8-15 (when notes permit) concept dicts and prerequisite/related edges."""
    concepts: list[dict[str, str]] = []
    seen: set[str] = set()

    for c in cards:
        name = str(c.get("concept", "")).strip()
        if name and name.lower() not in seen:
            seen.add(name.lower())
            concepts.append({"name": name[:56], "summary": str(c.get("answer", ""))[:240]})

    for t in terms:
        if len(concepts) >= 12:
            break
        tl = t.lower()
        if tl in seen or any(tl in existing for existing in seen):
            continue
        seen.add(tl)
        ctx = next((s for s in sentences if re.search(rf"\b{re.escape(t)}\b", s, re.I)), "")
        concepts.append({"name": t[:56], "summary": ctx[:240] or f"Key concept: {t}"})

    concepts = concepts[:15]
    names = [c["name"] for c in concepts]
    edges: list[dict[str, str]] = []
    edge_seen: set[tuple[int, int]] = set()

    for sent in sentences:
        present = [i for i, nm in enumerate(names) if re.search(rf"\b{re.escape(nm)}\b", sent, re.I)]
        for a_i in range(len(present)):
            for b_i in range(a_i + 1, len(present)):
                u, v = present[a_i], present[b_i]
                key = (min(u, v), max(u, v))
                if key not in edge_seen:
                    edge_seen.add(key)
                    edges.append({"source": names[u], "target": names[v], "relation": "relates_to"})

    # Chain sequential prerequisites if graph is sparse
    for i in range(1, len(names)):
        has_link = any(e["source"] == names[i] or e["target"] == names[i] for e in edges)
        if not has_link:
            parent_idx = 0 if i < 4 else (i - 1)
            edges.append({"source": names[parent_idx], "target": names[i], "relation": "prerequisite"})

    return concepts, edges


def build_summary(notes: str, sentences: list[str], terms: list[str]) -> dict[str, Any]:
    words = len(notes.split())
    scored = []
    for i, sent in enumerate(sentences):
        term_hits = sum(1 for t in terms if re.search(rf"\b{re.escape(t)}\b", sent, re.I))
        length_bonus = 1 if 30 <= len(sent) <= 180 else 0
        position_bonus = 1 if i < 2 else 0
        scored.append((term_hits * 2 + length_bonus + position_bonus, i, sent))
    top = [s for _, _, s in sorted(scored, key=lambda x: (-x[0], x[1]))[:4]]
    top_ordered = [s for s in sentences if s in top][:4]
    return {
        "takeaways": top_ordered or sentences[:3],
        "key_terms": terms[:10],
        "word_count": words,
        "reading_minutes": max(1, math.ceil(words / 180)),
    }


def generate_study_artifacts(
    notes: str,
    subject: str = "General",
    language: str = "English",
    gemini_fn: Callable[[Any, bool], str | None] | None = None,
) -> dict[str, Any]:
    """Generate flashcards, structured summary, and 8-15 concept map nodes/edges."""
    clean_notes = notes.strip()[:20000]
    sentences = _clean_sentences(clean_notes)
    terms = _extract_key_terms(clean_notes)

    if gemini_fn is not None:
        prompt = (
            f"Respond in {language}. Analyze these study notes and return valid JSON with keys:\n"
            "- `title`: concise 3-6 word title\n"
            "- `takeaways`: list of 3-4 concise bullet summaries\n"
            "- `cards`: up to 12 flashcards `{concept, question, answer, card_type}` (card_type: definition|cloze|concept)\n"
            "- `concepts`: 8-15 key concepts `{name, summary}`\n"
            "- `edges`: prerequisite links `{source, target, relation}` connecting concept names\n\n"
            + clean_notes
        )
        try:
            raw = gemini_fn(prompt, True)
            if raw:
                parsed = json.loads(_clean_json_text(raw))
                raw_cards = parsed.get("cards") if isinstance(parsed, dict) else []
                cards = []
                for item in (raw_cards or [])[:12]:
                    q = str(item.get("question") or item.get("q") or "").strip()
                    a = str(item.get("answer") or item.get("a") or "").strip()
                    c = str(item.get("concept") or subject).strip()
                    t = str(item.get("card_type") or "concept").strip()
                    if q and a:
                        cards.append({"concept": c[:56], "question": q[:280], "answer": a[:420], "card_type": t})
                if cards:
                    concepts = [
                        {"name": str(x.get("name", ""))[:56], "summary": str(x.get("summary", ""))[:240]}
                        for x in (parsed.get("concepts") or [])
                        if str(x.get("name", "")).strip()
                    ][:15]
                    if not concepts:
                        concepts, edges = _build_concepts_and_edges(sentences, cards, terms)
                    else:
                        valid_names = {c["name"] for c in concepts}
                        edges = [
                            {
                                "source": str(e.get("source", "")).strip(),
                                "target": str(e.get("target", "")).strip(),
                                "relation": str(e.get("relation", "prerequisite")).strip(),
                            }
                            for e in (parsed.get("edges") or [])
                            if str(e.get("source", "")).strip() in valid_names
                            and str(e.get("target", "")).strip() in valid_names
                        ]
                    summary = build_summary(clean_notes, sentences, terms)
                    if isinstance(parsed.get("takeaways"), list) and parsed["takeaways"]:
                        summary["takeaways"] = [str(x).strip() for x in parsed["takeaways"][:4] if str(x).strip()]
                    title = str(parsed.get("title") or "").strip()[:64] or (terms[0] if terms else clean_notes[:42])
                    return {
                        "title": title,
                        "subject": subject,
                        "language": language,
                        "cards": cards,
                        "concepts": concepts,
                        "edges": edges,
                        "summary": summary,
                        "ai_powered": True,
                    }
        except Exception:
            pass

    cards = [_sentence_to_card(sent, terms, idx) for idx, sent in enumerate(sentences[:12], start=1)]
    if not cards:
        cards = [{
            "concept": subject or "Core Concept",
            "question": f"What is the central idea of these {subject} notes?",
            "answer": clean_notes[:320],
            "card_type": "concept",
        }]
    concepts, edges = _build_concepts_and_edges(sentences, cards, terms)
    first_line = clean_notes.splitlines()[0].strip()
    inferred_title = (
        first_line[:52]
        if 4 <= len(first_line) <= 52 and ":" not in first_line[-1:]
        else (f"{subject} · {terms[0]}" if terms else clean_notes[:46])
    )
    return {
        "title": inferred_title,
        "subject": subject,
        "language": language,
        "cards": cards,
        "concepts": concepts,
        "edges": edges,
        "summary": build_summary(clean_notes, sentences, terms),
        "ai_powered": False,
    }


def evaluate_explain(
    concept: str,
    reference_answer: str,
    explanation: str,
    language: str = "English",
    gemini_fn: Callable[[Any, bool], str | None] | None = None,
) -> dict[str, Any]:
    """Evaluate a student's Feynman teach-back explanation."""
    exp = explanation.strip()
    if gemini_fn is not None:
        prompt = (
            f"Respond in {language}. Compare the student's plain-language explanation against the reference notes "
            "and return valid JSON with exact keys:\n"
            "- `score` (integer 0-100)\n"
            "- `correct_points` (list of 1-4 concise strings)\n"
            "- `gaps` (list of 1-4 missing key ideas)\n"
            "- `misconceptions` (list of 0-2 inaccuracies, empty if none)\n"
            "- `follow_up_question` (one probing Socratic question)\n"
            f"Concept: {concept}\nReference: {reference_answer}\nStudent explanation: {exp}"
        )
        try:
            raw = gemini_fn(prompt, True)
            if raw:
                data = json.loads(_clean_json_text(raw))
                score = max(0, min(100, int(data.get("score", 70))))
                return {
                    "score": score,
                    "clarity_score": score,
                    "correct_points": [str(x) for x in (data.get("correct_points") or [])[:4]],
                    "gaps": [str(x) for x in (data.get("gaps") or [])[:4]],
                    "misconceptions": [str(x) for x in (data.get("misconceptions") or [])[:2]],
                    "follow_up_question": str(data.get("follow_up_question") or f"Can you give one everyday analogy for {concept}?"),
                    "strength_tag": "Feynman Ready" if score >= 80 else ("Growing Clarity" if score >= 58 else "Needs Grounding"),
                    "feedback": str(data.get("follow_up_question") or "Good effort! Try sharpening the missing gaps."),
                }
        except Exception:
            pass

    ref_tokens = [
        t.lower() for t in re.findall(r"\b[A-Za-z][A-Za-z0-9\-]{2,}\b", f"{concept} {reference_answer}")
        if t.lower() not in STOPWORDS
    ]
    ref_unique = list(dict.fromkeys(ref_tokens))[:10]
    exp_lower = exp.lower()

    covered = [t for t in ref_unique if t in exp_lower]
    missing = [t for t in ref_unique if t not in exp_lower]

    word_count = len(exp.split())
    coverage_ratio = (len(covered) / len(ref_unique)) if ref_unique else 0.5
    has_analogy = bool(re.search(r"\b(like|imagine|for example|such as|similar to|think of|acts like|basically)\b", exp_lower))
    has_structure = word_count >= 12

    score = int(round(28 + coverage_ratio * 50 + (12 if has_analogy else 0) + (10 if has_structure else min(8, word_count * 0.6))))
    if word_count < 6:
        score = min(score, 26)
    score = max(12, min(98, score))

    misconceptions: list[str] = []
    if word_count < 8:
        misconceptions.append("Too brief to demonstrate cause-and-effect understanding.")
    if re.search(r"\bnever\b|\balways\b", exp_lower) and len(covered) < 2:
        misconceptions.append("Uses absolute phrasing without anchoring in the core mechanism.")

    correct_points = (
        [f"Connected key idea: '{t}'" for t in covered[:4]]
        if covered else ["Attempted a plain-language explanation."]
    )
    if has_analogy:
        correct_points.append("Used an intuitive analogy to simplify the mechanism.")

    gaps = [f"Missing connection to '{t}'" for t in missing[:4]]
    follow_up = (
        f"How would you explain what happens if {concept} stopped working, and how does '{missing[0]}' fit in?"
        if missing else f"Great clarity! Can you connect {concept} to one real-world application?"
    )

    if score >= 80:
        tag = "Feynman Ready"
        feedback = "Crystal clear! You explained the core mechanism simply without hiding behind jargon."
    elif score >= 58:
        tag = "Growing Clarity"
        feedback = f"Solid start ({language} mode). Connect {', '.join(missing[:2]) or 'one concrete example'} to bridge remaining gaps."
    else:
        tag = "Needs Grounding"
        feedback = f"Walk through why {concept} matters step-by-step and weave in {', '.join(missing[:3]) or 'the key mechanism'}."

    return {
        "score": score,
        "clarity_score": score,
        "correct_points": correct_points,
        "gaps": gaps,
        "misconceptions": misconceptions,
        "follow_up_question": follow_up,
        "covered_terms": covered[:6],
        "missing_terms": missing[:5],
        "strength_tag": tag,
        "feedback": feedback,
    }


def generate_practice_questions_from_notes(
    notes: str,
    subject: str = "General",
    language: str = "English",
    gemini_fn: Callable[[Any, bool], str | None] | None = None,
) -> list[dict[str, Any]]:
    """Build up to 5 practice MCQs from a student's notes (0 leaderboard XP)."""
    clean_notes = notes.strip()[:12000]
    if gemini_fn is not None:
        prompt = (
            f"Respond in {language}. Generate 5 multiple-choice questions as JSON list of "
            "`{concept, question, options (4 strings), correct (0-3 int), explanation}` from these notes:\n"
            + clean_notes
        )
        try:
            raw = gemini_fn(prompt, True)
            if raw:
                items = json.loads(_clean_json_text(raw))
                out = []
                for it in (items if isinstance(items, list) else [])[:5]:
                    opts = [str(o) for o in (it.get("options") or [])][:4]
                    if len(opts) == 4 and it.get("question"):
                        out.append({
                            "subject": subject,
                            "concept": str(it.get("concept") or subject)[:48],
                            "body": str(it.get("question")),
                            "options": opts,
                            "correct": max(0, min(3, int(it.get("correct", 0)))),
                            "explanation": str(it.get("explanation") or ""),
                        })
                if out:
                    return out
        except Exception:
            pass

    artifacts = generate_study_artifacts(clean_notes, subject=subject, language=language)
    cards = artifacts["cards"]
    all_answers = list(dict.fromkeys(c["answer"] for c in cards))
    out: list[dict[str, Any]] = []
    for i, c in enumerate(cards[:5]):
        distractors = [a for a in all_answers if a != c["answer"]][:3]
        while len(distractors) < 3:
            distractors.append(f"Unrelated mechanism ({len(distractors) + 1})")
        opts = [c["answer"], *distractors]
        shift = (i + 1) % 4
        rotated = opts[shift:] + opts[:shift]
        out.append({
            "subject": subject,
            "concept": c["concept"],
            "body": c["question"],
            "options": rotated,
            "correct": rotated.index(c["answer"]),
            "explanation": c["answer"],
        })
    return out


def summarize_chat_messages(
    messages: list[dict[str, Any]],
    room_name: str,
    language: str = "English",
    gemini_fn: Callable[[Any, bool], str | None] | None = None,
) -> dict[str, Any]:
    """Summarize recent room messages into takeaways and open questions."""
    transcript = "\n".join(f"{m['name']}: {m['body']}" for m in messages[-20:])
    if gemini_fn is not None and transcript:
        prompt = (
            f"Respond in {language}. Summarize this study room discussion ('{room_name}') as JSON "
            "`{summary, key_points (list), open_questions (list)}`:\n" + transcript
        )
        try:
            raw = gemini_fn(prompt, True)
            if raw:
                data = json.loads(_clean_json_text(raw))
                return {
                    "summary": str(data.get("summary") or ""),
                    "key_points": [str(x) for x in (data.get("key_points") or [])[:5]],
                    "open_questions": [str(x) for x in (data.get("open_questions") or [])[:3]],
                }
        except Exception:
            pass

    human_msgs = [m["body"].strip() for m in messages if m.get("msg_type") != "ai" and m.get("body")]
    questions = [b for b in human_msgs if "?" in b][:3]
    insights = [b for b in human_msgs if "?" not in b][-4:]
    return {
        "summary": f"Summary of {room_name} across {len(messages)} messages ({language}).",
        "key_points": insights or ["Peers shared active questions and concept checks."],
        "open_questions": questions or ["No unanswered questions flagged."],
    }


def apply_sm2(card: dict[str, Any], grade: str) -> dict[str, Any]:
    """SM-2 spaced repetition update; card counts as mastered when interval_days >= 21."""
    reps = int(card.get("reps", 0))
    interval = int(card.get("interval_days", 0))
    ease = float(card.get("ease", 2.5))
    grade = grade.lower().strip()

    if grade == "again":
        reps = 0
        interval = 0
        ease = max(1.3, ease - 0.2)
    elif grade == "hard":
        reps = max(1, reps)
        interval = max(1, round(interval * 1.2)) if interval else 1
        ease = max(1.3, ease - 0.15)
    elif grade == "easy":
        reps += 1
        interval = 4 if reps == 1 else (12 if reps == 2 else max(5, round(interval * ease * 1.35)))
        ease = min(3.0, ease + 0.15)
    else:  # "good"
        reps += 1
        interval = 1 if reps == 1 else (6 if reps == 2 else max(2, round(interval * ease)))

    mastered = 1 if interval >= 21 else 0
    due_dt = datetime.now(timezone.utc) + timedelta(days=interval)
    return {
        "reps": reps,
        "interval_days": interval,
        "ease": round(ease, 2),
        "mastered": mastered,
        "last_rating": grade,
        "due_on": due_dt.date().isoformat(),
        "due_at": due_dt.strftime("%Y-%m-%d %H:%M:%S"),
    }


def extract_text_from_upload(
    filename: str,
    raw_bytes: bytes,
    gemini_fn: Callable[..., str | None] | None = None,
) -> tuple[str, str]:
    """Extract plain text from TXT, MD, CSV, PDF, DOCX, or Images (Gemini Vision / pytesseract)."""
    low = filename.lower()

    if low.endswith((".txt", ".md", ".csv")):
        try:
            return raw_bytes.decode("utf-8"), "text"
        except UnicodeDecodeError:
            return raw_bytes.decode("latin-1", errors="replace"), "text"

    if low.endswith(".pdf"):
        reader = None
        try:
            from pypdf import PdfReader  # type: ignore
            reader = PdfReader(io.BytesIO(raw_bytes))
        except ImportError:
            try:
                from PyPDF2 import PdfReader  # type: ignore
                reader = PdfReader(io.BytesIO(raw_bytes))
            except ImportError as exc:
                raise RuntimeError("PDF reader library not installed.") from exc
        pages = [page.extract_text() or "" for page in reader.pages]
        return "\n".join(p.strip() for p in pages if p.strip()), "pdf"

    if low.endswith(".docx"):
        try:
            from docx import Document  # type: ignore
            doc = Document(io.BytesIO(raw_bytes))
            return "\n".join(p.text for p in doc.paragraphs if p.text.strip()), "docx"
        except Exception:
            with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
                xml_bytes = zf.read("word/document.xml")
            root = ET.fromstring(xml_bytes)
            paragraphs = []
            for p in root.iter():
                if p.tag.endswith("}p"):
                    texts = [t.text for t in p.iter() if t.tag.endswith("}t") and t.text]
                    if texts:
                        paragraphs.append("".join(texts))
            return "\n".join(paragraphs), "docx"

    if low.endswith((".png", ".jpg", ".jpeg", ".webp")):
        if gemini_fn is not None:
            try:
                from google.genai import types  # type: ignore
                mime = "image/png" if low.endswith(".png") else ("image/webp" if low.endswith(".webp") else "image/jpeg")
                extracted = gemini_fn([
                    "Extract all readable study notes, headings, and formulas from this image as clean plain text.",
                    types.Part.from_bytes(data=raw_bytes, mime_type=mime),
                ], False)
                if extracted:
                    return extracted.strip(), "gemini-vision"
            except Exception:
                pass
        try:
            from PIL import Image  # type: ignore
            import pytesseract  # type: ignore
            img = Image.open(io.BytesIO(raw_bytes))
            text = pytesseract.image_to_string(img).strip()
            if text:
                return text, "pytesseract"
        except Exception:
            pass
        raise ValueError("IMAGE_OCR_UNAVAILABLE")

    raise ValueError("UNSUPPORTED_FORMAT")
