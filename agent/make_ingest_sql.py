"""
הופך תוצאות סריקה ידנית (JSON) לקובץ SQL אחד שמדביקים ב-Supabase SQL Editor.
content_hash מחושב באותה דרך כמו בסוכן האוטומטי, כך שאין כפילויות כשעוברים אליו.

שימוש:  python make_ingest_sql.py scan.json > scan.sql
מבנה ה-JSON:
{"user_email": "...", "queries": 3, "min_score": 50,
 "jobs": [{"title","company","city","summary","hybrid","posted","urls":[...],"score","level","why","gaps"}],
 "closed_urls": [...]}
"""
import json
import secrets
import sys

from scan import content_hash


def build(data):
    jobs = []
    for j in data.get("jobs", []):
        urls = [u for u in j.get("urls", []) if isinstance(u, str) and u.startswith("https://")]
        if not j.get("title") or not urls:
            continue
        j = dict(j, urls=urls, content_hash=content_hash(j))
        jobs.append(j)
    payload = dict(data, jobs=jobs)
    body = json.dumps(payload, ensure_ascii=False, indent=1)
    tag = "j" + secrets.token_hex(4)  # dollar-quote ייחודי: אין צורך לברוח מגרשיים
    while f"${tag}$" in body:
        tag = "j" + secrets.token_hex(4)
    return (f"-- סריקה ידנית עבור {data.get('user_email')}: {len(jobs)} משרות\n"
            f"select public.ingest_scan(${tag}${body}${tag}$::jsonb);\n")


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as f:
        sys.stdout.write(build(json.load(f)))
