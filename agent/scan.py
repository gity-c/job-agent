"""
סוכן הסריקה וההתאמה – גרסת פיילוט.

ריצה אחת:
  1. בונה רשימת חיפושים ממוקדים מתוך הפרופילים הפעילים (תפקיד × אזור), בלי כפילויות.
  2. לכל חיפוש: Claude עם כלי חיפוש מחזיר משרות פתוחות במבנה JSON קבוע.
  3. שומר למאגר המשותף (jobs + postings), עם dedupe לפי content_hash.
  4. לכל משתמשת: מדרג רק את המשרות שהחיפושים שלה מצאו ועוד לא דורגו עבורה.
  5. בריצה הראשונה של היום: בודק אם משרות פעילות בלוחות ירדו מהאוויר.

משתני סביבה: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ANTHROPIC_API_KEY
אופציונליים: SEARCH_MODEL, MATCH_MODEL, WEB_SEARCH_TOOL, MAX_QUERIES, MAX_SEARCHES_PER_QUERY,
             MIN_SCORE, FORCE_RUN, FORCE_CLOSE_CHECK, DRY_RUN
"""
import hashlib
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import requests

from db import DB

IL = ZoneInfo("Asia/Jerusalem")
SEARCH_MODEL = os.environ.get("SEARCH_MODEL", "claude-sonnet-5-5")
MATCH_MODEL = os.environ.get("MATCH_MODEL", "claude-haiku-5-5")
WEB_SEARCH_TOOL = os.environ.get("WEB_SEARCH_TOOL", "web_search_20250305")
MAX_QUERIES = int(os.environ.get("MAX_QUERIES", "20"))
MAX_SEARCHES_PER_QUERY = int(os.environ.get("MAX_SEARCHES_PER_QUERY", "4"))
MIN_SCORE = int(os.environ.get("MIN_SCORE", "50"))

# $ למיליון טוקנים (קלט, פלט). מחירון Claude API, דצמבר 2026. לעדכן כשמשתנה.
PRICES = {"claude-haiku-5-5": (0.10, 0.50), "claude-sonnet-5-5": (2.0, 10.0), "claude-opus-5-5": (4.0, 20.0)}
WEB_SEARCH_PRICE = 0.01  # $10 לכל 1,000 חיפושים

CLOSED_MARKERS = [
    "המשרה אינה פעילה", "המשרה הוסרה", "המשרה נסגרה", "משרה זו אינה זמינה", "המשרה כבר לא",
    "המודעה הוסרה", "no longer accepting", "this job is no longer", "position has been filled", "job has expired",
]


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def is_shabbat(t=None):
    """לא סורקים בשבת: משישי 14:00 עד מוצאי שבת 20:45 (שעון ישראל)."""
    t = t or datetime.now(IL)
    if t.weekday() == 4 and (t.hour, t.minute) >= (14, 0):
        return True
    if t.weekday() == 5 and (t.hour, t.minute) < (20, 45):
        return True
    return False


# ---------------------------------------------------------------- Claude
def claude(messages, model, system, tools=None, max_tokens=4000):
    """קריאה ל-Messages API. ממשיך אוטומטית כשהשרת עוצר באמצע חיפושים (pause_turn)."""
    key = os.environ["ANTHROPIC_API_KEY"]
    body = {"model": model, "max_tokens": max_tokens, "system": system, "messages": list(messages)}
    if tools:
        body["tools"] = tools
    texts, usage = [], {"input_tokens": 0, "output_tokens": 0, "web_searches": 0}
    for _ in range(4):
        r = requests.post(
            "https://api.anthropic.com/v1/messages",
            headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
            json=body, timeout=300,
        )
        if r.status_code >= 400:
            raise RuntimeError(f"Claude API {r.status_code}: {r.text[:500]}")
        data = r.json()
        u = data.get("usage", {})
        usage["input_tokens"] += u.get("input_tokens", 0)
        usage["output_tokens"] += u.get("output_tokens", 0)
        usage["web_searches"] += (u.get("server_tool_use") or {}).get("web_search_requests", 0)
        texts += [b.get("text", "") for b in data.get("content", []) if b.get("type") == "text"]
        if data.get("stop_reason") != "pause_turn":
            break
        body["messages"] = body["messages"] + [{"role": "assistant", "content": data["content"]}]
    return "\n".join(texts), usage


def cost(model, usage):
    pin, pout = PRICES.get(model, (0, 0))
    return round(usage["input_tokens"] / 1e6 * pin + usage["output_tokens"] / 1e6 * pout
                 + usage.get("web_searches", 0) * WEB_SEARCH_PRICE, 5)


def parse_json_array(text):
    m = re.search(r"```(?:json)?\s*(\[.*?\])\s*```", text, re.S)
    raw = m.group(1) if m else None
    if raw is None:
        i, j = text.find("["), text.rfind("]")
        raw = text[i:j + 1] if i >= 0 and j > i else "[]"
    try:
        data = json.loads(raw)
        return data if isinstance(data, list) else []
    except json.JSONDecodeError:
        return []


# ---------------------------------------------------------------- חיפוש
SEARCH_SYSTEM = """You are a job-search agent for job seekers in Israel. Use web search to find CURRENTLY OPEN job postings.
Rules:
- Only individual job postings (one job per URL) on Israeli job boards, placement-company sites or employer career pages.
  Never return search-result pages, category pages or articles.
- Only URLs that actually appeared in your search results. Never invent or guess a URL.
- Skip postings that look expired or older than about 30 days.
- Do not use LinkedIn URLs.
- Write title, city and summary in Hebrew as they appear in the posting.
Return ONLY a JSON array in a ```json block. Each item:
{"title": str, "company": str|null, "city": str|null, "url": str, "source": str (site domain),
 "posted": str|null (as written), "hybrid": "yes"|"no"|"unknown", "summary": str (max 300 chars: main duties, scope, hours, requirements)}
Return [] if nothing relevant was found."""


def search_jobs(query, terms=None):
    msg = (f"מצאי משרות פתוחות בישראל עבור החיפוש: \"{query}\".\n"
           + (f"ניסוחים נוספים שבהם התפקיד מופיע במודעות: {', '.join(terms)}.\n" if terms else
              "אם בשם התפקיד יש שגיאת כתיב או ניסוח לא מקובל, תקני אותו לניסוח המקובל במודעות לפני החיפוש.\n")
           + "חפשי בכמה אתרים (למשל לוחות דרושים, חברות השמה ואתרי מעסיקים) והחזירי עד 15 משרות שונות.")
    tools = [{"type": WEB_SEARCH_TOOL, "name": "web_search", "max_uses": MAX_SEARCHES_PER_QUERY,
              "user_location": {"type": "approximate", "country": "IL", "timezone": "Asia/Jerusalem"}}]
    text, usage = claude([{"role": "user", "content": msg}], SEARCH_MODEL, SEARCH_SYSTEM, tools=tools, max_tokens=6000)
    jobs = []
    for j in parse_json_array(text):
        if not isinstance(j, dict):
            continue
        url, title = str(j.get("url") or "").strip(), str(j.get("title") or "").strip()
        if not title or not url.startswith("https://") or "linkedin.com" in url:
            continue
        hy = j.get("hybrid") if j.get("hybrid") in ("yes", "no", "unknown") else "unknown"
        jobs.append({"title": title[:200], "company": (j.get("company") or None), "city": (j.get("city") or None),
                     "url": url[:1000], "source": str(j.get("source") or "")[:100], "posted": (j.get("posted") or None),
                     "hybrid": hy, "summary": str(j.get("summary") or "")[:600]})
    return jobs, usage


def norm(s):
    s = (s or "").lower()
    s = re.sub(r"דרוש[/\\]?ה|דרושים|דרושה|דרוש", " ", s)
    s = re.sub(r"[^\w\u0590-\u05FF]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def content_hash(j):
    return hashlib.sha1(f"{norm(j['title'])}|{norm(j.get('company'))}|{norm(j.get('city'))}".encode()).hexdigest()


def profile_roles(p, roles_by_id):
    """[(label, terms)] לפרופיל: תפקידים מהרשימה, ואז "אחר", ואם אין – השדה הישן roles."""
    out = [(roles_by_id[i]["label"], roles_by_id[i].get("search_terms") or []) for i in (p.get("role_ids") or []) if i in roles_by_id]
    other = [x.strip() for x in re.split(r"[,،]", p.get("roles_other") or "") if x.strip()]
    out += [(o, []) for o in other]
    if not out:
        out = [(r.strip(), []) for r in (p.get("roles") or []) if r.strip()]
    return out


SUGGEST_SYSTEM = """You read a job seeker's CV (Israel) and pick the 2-5 roles from the given list that she is most likely
to be hired for now, based on her experience and education. Prefer roles from the list; only if nothing fits, propose one
short Hebrew job title in "other". Return ONLY JSON in a ```json block: {"role_ids": [int], "other": str|null}"""


def suggest_roles(db, profile, roles_by_id, ledger):
    """לפרופיל בלי תפקידים: מציע תפקידים לפי קורות החיים, שומר עם roles_source='cv' (ממתין לאישור בלוח)."""
    catalog = [{"id": r["id"], "label": r["label"], "category": r.get("category")} for r in roles_by_id.values()]
    msg = "רשימת התפקידים:\n" + json.dumps(catalog, ensure_ascii=False) + "\n\nקורות החיים:\n" + (profile.get("cv_text") or "")[:6000]
    text, usage = claude([{"role": "user", "content": msg}], MATCH_MODEL, SUGGEST_SYSTEM, max_tokens=500)
    ledger.append({"user_id": profile["id"], "kind": "suggest", "model": MATCH_MODEL, **usage, "cost_usd": cost(MATCH_MODEL, usage)})
    m = re.search(r"\{.*\}", text, re.S)
    try:
        data = json.loads(m.group(0)) if m else {}
    except json.JSONDecodeError:
        data = {}
    ids = [i for i in (data.get("role_ids") or []) if isinstance(i, int) and i in roles_by_id][:5]
    other = (data.get("other") or "").strip() or None
    if not ids and not other:
        return False
    labels = [roles_by_id[i]["label"] for i in ids] + ([other] if other else [])
    db.update("profiles", {"role_ids": ids, "roles_other": other, "roles": labels, "roles_source": "cv"}, id=f"eq.{profile['id']}")
    profile.update(role_ids=ids, roles_other=other, roles=labels, roles_source="cv")
    print(f"  הוצעו תפקידים לפי קורות החיים ל-{profile.get('full_name') or profile['id']}: {', '.join(labels)}")
    return True


def build_queries(profiles, roles_by_id=None):
    """תפקיד × אזור, מאוחד בין כל המשתמשות. מחזיר {query: {"users": set, "terms": [...]}}."""
    roles_by_id = roles_by_id or {}
    q = {}
    for p in profiles:
        areas = p.get("areas") or ["ישראל"]
        for label, terms in profile_roles(p, roles_by_id):
            for area in areas:
                key = f"{label} {area.strip()}".strip()
                e = q.setdefault(key, {"users": set(), "terms": list(terms)})
                e["users"].add(p["id"])
    return dict(list(q.items())[:MAX_QUERIES])


def in_list(values):
    return "in.(" + ",".join('"' + str(v).replace('"', '') + '"' for v in values) + ")"


def store_jobs(db, found):
    """שומר משרות ופרסומים. מחזיר {content_hash: job_id} ומספר המשרות החדשות."""
    by_hash = {}
    for j in found:
        by_hash.setdefault(content_hash(j), j)
    if not by_hash:
        return {}, 0
    rows = [{"content_hash": h, "title": j["title"], "company": j["company"], "city": j["city"], "summary": j["summary"],
             "hybrid": j["hybrid"], "posted": j["posted"]} for h, j in by_hash.items()]
    inserted = db.insert("jobs", rows, on_conflict="content_hash")
    ids = {}
    hashes = list(by_hash)
    for i in range(0, len(hashes), 50):
        for r in db.select("jobs", select="id,content_hash", content_hash=in_list(hashes[i:i + 50])):
            ids[r["content_hash"]] = r["id"]
        db.update("jobs", {"last_seen": now_iso(), "status": "open", "closed_at": None},
                  content_hash=in_list(hashes[i:i + 50]))
    postings, seen_urls = [], set()
    for j in found:
        h = content_hash(j)
        if h in ids and j["url"] not in seen_urls:
            seen_urls.add(j["url"])
            postings.append({"job_id": ids[h], "url": j["url"], "source": j["source"], "last_seen": now_iso()})
    if postings:
        db.insert("postings", postings, on_conflict="url", merge=True, returning=False)
    return ids, len(inserted)


# ---------------------------------------------------------------- התאמה
MATCH_SYSTEM = """You match job postings to one job seeker in Israel. Be honest and practical.
Score 0-100 how well each job fits HER: the roles and areas she wants, her stated requirements
(for example part-time, hours, work environment, commute), and her CV. A job that breaks a stated requirement scores below 40.
Return ONLY a JSON array in a ```json block, one item per job:
{"id": int, "score": int, "level": "high"|"medium"|"low", "why": str (Hebrew, max 20 words), "gaps": str (Hebrew, max 20 words, or "")}"""


def match_jobs(profile, jobs):
    prof = {"roles": profile.get("roles") or [x.strip() for x in re.split(r"[,،]", profile.get("roles_other") or "") if x.strip()], "areas": profile.get("areas"), "requirements": profile.get("must_have"),
            "city": profile.get("city"), "cv": (profile.get("cv_text") or "")[:4000]}
    items = [{"id": j["id"], "title": j["title"], "company": j.get("company"), "city": j.get("city"),
              "hybrid": j.get("hybrid"), "summary": j.get("summary")} for j in jobs]
    msg = "המחפשת:\n" + json.dumps(prof, ensure_ascii=False) + "\n\nהמשרות:\n" + json.dumps(items, ensure_ascii=False)
    text, usage = claude([{"role": "user", "content": msg}], MATCH_MODEL, MATCH_SYSTEM, max_tokens=4000)
    out = {}
    for r in parse_json_array(text):
        try:
            jid, score = int(r["id"]), max(0, min(100, int(r["score"])))
        except (KeyError, TypeError, ValueError):
            continue
        lvl = r.get("level") if r.get("level") in ("high", "medium", "low") else ("high" if score >= 75 else "medium" if score >= 50 else "low")
        out[jid] = {"score": score, "level": lvl, "why": str(r.get("why") or "")[:300], "gaps": str(r.get("gaps") or "")[:300]}
    return out, usage


def match_for_profile(db, profile, job_ids, ledger):
    if not job_ids:
        return 0
    job_ids = list(job_ids)
    done = set()
    for i in range(0, len(job_ids), 50):
        for r in db.select("matches", select="job_id", user_id=f"eq.{profile['id']}", job_id=in_list(job_ids[i:i + 50])):
            done.add(r["job_id"])
    todo = [j for j in job_ids if j not in done]
    if not todo:
        return 0
    jobs = []
    for i in range(0, len(todo), 50):
        jobs += db.select("jobs", select="id,title,company,city,hybrid,summary", id=in_list(todo[i:i + 50]), status="eq.open")
    excl = [e.strip().lower() for e in (profile.get("exclude_companies") or []) if e.strip()]
    blocked = [j for j in jobs if excl and any(e in (j.get("company") or "").lower() for e in excl)]
    jobs = [j for j in jobs if j not in blocked]
    # PostgREST דורש שלכל השורות בהכנסה אחת יהיו אותם מפתחות
    rows = [{"user_id": profile["id"], "job_id": j["id"], "score": 0, "level": "low",
             "why": "חברה שביקשת לא להציג", "gaps": "", "status": "filtered"} for j in blocked]
    new = 0
    for i in range(0, len(jobs), 25):
        chunk = jobs[i:i + 25]
        res, usage = match_jobs(profile, chunk)
        ledger.append({"user_id": profile["id"], "kind": "match", "model": MATCH_MODEL, **usage, "cost_usd": cost(MATCH_MODEL, usage)})
        for j in chunk:
            m = res.get(j["id"])
            if not m:
                continue
            ok = m["score"] >= MIN_SCORE
            new += ok
            rows.append({"user_id": profile["id"], "job_id": j["id"], **m, "status": "new" if ok else "filtered"})
    if rows:
        db.insert("matches", rows, on_conflict="user_id,job_id", returning=False)
    return new


# ---------------------------------------------------------------- סגירה
def close_check(db):
    active = db.select("matches", select="job_id", status="in.(new,approved)")
    ids = sorted({r["job_id"] for r in active})
    closed = 0
    ua = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
    for i in range(0, len(ids), 50):
        for job in db.select("jobs", select="id,postings(url)", id=in_list(ids[i:i + 50]), status="eq.open"):
            urls = [p["url"] for p in job.get("postings") or []]
            if not urls:
                continue
            gone = False
            try:
                r = requests.get(urls[0], headers=ua, timeout=15, allow_redirects=True)
                gone = r.status_code in (404, 410) or any(m.lower() in r.text.lower() for m in CLOSED_MARKERS)
            except requests.RequestException:
                pass  # שגיאת רשת זמנית: לא סוגרים
            if gone:
                closed += 1
                db.update("jobs", {"status": "closed", "closed_at": now_iso(), "last_checked": now_iso()}, id=f"eq.{job['id']}")
                db.update("matches", {"status": "closed"}, job_id=f"eq.{job['id']}", status="in.(new,approved)")
            else:
                db.update("jobs", {"last_checked": now_iso()}, id=f"eq.{job['id']}")
            time.sleep(1)  # קצב עדין מול האתרים
    return closed


# ---------------------------------------------------------------- ריצה
def main():
    if is_shabbat() and not os.environ.get("FORCE_RUN"):
        print("שבת – לא סורקים.")
        return 0
    db = DB()
    run = db.insert("scan_runs", [{"started_at": now_iso()}])[0]
    stats = {"queries": 0, "jobs_found": 0, "jobs_new": 0, "matches_new": 0, "closed": 0}
    ledger = []
    try:
        profiles = db.select("profiles", select="*", active="eq.true")
        roles_by_id = {r["id"]: r for r in db.select("roles", select="id,category,label,search_terms", active="eq.true")}
        for p in profiles:
            if not profile_roles(p, roles_by_id) and (p.get("cv_text") or "").strip():
                try:
                    suggest_roles(db, p, roles_by_id, ledger)
                except Exception as e:
                    print(f"  ! הצעת תפקידים נכשלה: {e}")
        profiles = [p for p in profiles if profile_roles(p, roles_by_id)]
        queries = build_queries(profiles, roles_by_id)
        stats["queries"] = len(queries)
        print(f"{len(profiles)} פרופילים, {len(queries)} חיפושים")

        found_all, found_by_query = [], {}
        for q in queries:
            try:
                jobs, usage = search_jobs(q, queries[q]["terms"])
            except Exception as e:  # חיפוש אחד שנכשל לא מפיל את הריצה
                print(f"  ! {q}: {e}")
                continue
            ledger.append({"user_id": None, "kind": "search", "model": SEARCH_MODEL, **usage, "cost_usd": cost(SEARCH_MODEL, usage)})
            found_by_query[q] = jobs
            found_all += jobs
            print(f"  {q}: {len(jobs)} משרות")
        stats["jobs_found"] = len(found_all)

        ids, stats["jobs_new"] = store_jobs(db, found_all)

        for p in profiles:
            mine = set()
            for q, e in queries.items():
                if p["id"] in e["users"]:
                    mine |= {ids[content_hash(j)] for j in found_by_query.get(q, []) if content_hash(j) in ids}
            n = match_for_profile(db, p, mine, ledger)
            stats["matches_new"] += n
            print(f"  {p.get('full_name') or p['id']}: {n} התאמות חדשות")

        if datetime.now(IL).hour < 9 or os.environ.get("FORCE_CLOSE_CHECK"):
            stats["closed"] = close_check(db)
            print(f"  נסגרו {stats['closed']} משרות")

        if ledger:
            db.insert("usage_ledger", ledger, returning=False)
        db.update("scan_runs", {**stats, "finished_at": now_iso()}, id=f"eq.{run['id']}")
        total = sum(x["cost_usd"] for x in ledger)
        print(f"סיום: {stats} | עלות הריצה כ-${total:.3f}")
        return 0
    except Exception as e:
        db.update("scan_runs", {**stats, "finished_at": now_iso(), "error": str(e)[:2000]}, id=f"eq.{run['id']}")
        if ledger:
            try:
                db.insert("usage_ledger", ledger, returning=False)
            except Exception:
                pass
        raise


if __name__ == "__main__":
    sys.exit(main())
