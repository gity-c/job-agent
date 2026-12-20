# CLAUDE.md – job-agent

כלי למציאת משרות והגשת קורות חיים לבוגרות סמינר ולנשים חרדיות. בעלת הפרויקט: גיטי (GitHub: `gity-c`), DBA ותיקה, מפתחת לבד עם Claude.
כרגע בשלב פיילוט: כ-5 משתמשות, ללא תשלום. סיכום עסקי מלא נמצא במסמך "סיכום פרויקט" בפרויקט ב-claude.ai, לא בריפו.

## איך לעבוד איתי
- לענות בעברית. מונחים טכניים, שמות קבצים, פקודות וקוד נשארים באנגלית.
- קודם הסבר וארכיטקטורה, אחר כך קוד. בשינוי לא טריוויאלי: לתאר בקצרה מה ישתנה ולמה, ורק אז לכתוב.
- כל שינוי ב-branch ו-PR לאישור, לא push ישיר ל-`main`. `main` מתפרסם אוטומטית ללוח החי.
- הודעות commit באנגלית, קצרות.
- לעולם לא לכתוב מפתחות, סיסמאות או `service_role` בקוד, בקבצים או בצ'אט. הכול ב-GitHub Secrets.
- לא להמציא נתונים על משרות. כל משרה נשענת על קישור שבאמת נפתח או הופיע בחיפוש.
- להיות כנה על מה שלא נבדק: לומר במפורש אם משהו נבדק רק בתצוגה מקדימה ולא באתר החי.

## ארכיטקטורה

```
GitHub Actions (מתוזמן) → agent/scan.py + Claude API → Supabase ← web/ (לוח המשתמשת ב-GitHub Pages)
                                                                    ↑
                                         extension/ (תוסף Chrome שממלא טפסי הגשה)
```

- **מאגר משותף אחד:** משרות נשמרות פעם אחת ב-`jobs`, עם זיהוי כפילויות לפי `content_hash`. מקורות (קישורים) ב-`postings`. ההתאמה לכל משתמשת נשמרת ב-`matches`.
- **שני מסלולי סריקה עם אותו `content_hash`:**
  1. **אוטומטי:** `agent/scan.py` רץ ב-GitHub Actions עם Claude API ו-web search. **כבוי כרגע**: אין `ANTHROPIC_API_KEY`, וה-`schedule` ב-`.github/workflows/scan.yml` בהערה.
  2. **ידני (המצב הנוכחי):** Claude בצ'אט מחפש ומדרג, כותב JSON, `agent/make_ingest_sql.py` (הפונקציה `build`) הופך אותו ל-SQL שקורא ל-`public.ingest_scan`, וה-SQL רץ דרך החיבור ל-Supabase.
- **לא סורקים בשבת.** `is_shabbat()` ב-`scan.py`, והתזמון ב-workflow בנוי סביב זה.

## מבנה הריפו

| נתיב | תוכן |
|---|---|
| `db/schema.sql` | טבלאות: `profiles`, `jobs`, `postings`, `matches`, `events`, `usage_ledger`, `scan_runs`; RLS; `handle_new_user` |
| `db/roles.sql` | טבלת `roles` (תפקידים מובנים + `search_terms`) והרשאות על `role_ids`, `roles_other`, `roles_source` |
| `db/ingest.sql` | `public.ingest_scan(jsonb)` לקליטת סריקה ידנית |
| `agent/scan.py` | סריקה, `content_hash`, הצעת תפקידים מקורות החיים (`suggest_roles`), התאמה (`match_jobs`), בדיקת סגירה |
| `agent/make_ingest_sql.py` | `build(data)` – JSON של סריקה ידנית ל-SQL. מבנה ה-JSON מתועד בראש הקובץ |
| `web/` | הלוח: `index.html`, `app.js`, `config.js` (URL ו-anon key ציבוריים בלבד), `vendor/` (supabase-js, pdf.js, mammoth) |
| `extension/` | תוסף Chrome "עוזרת הגשה". השליחה עצמה תמיד בלחיצה של המשתמשת |
| `.github/workflows/pages.yml` | פרסום `web/` ל-GitHub Pages בכל push ל-`main` |
| `.github/workflows/scan.yml` | הסריקה האוטומטית (מתוזמנת כשהיא מופעלת, וגם הרצה ידנית) |

## Supabase
- פרויקט `job-agent`, project_id `jjlfczixhlkpeztpkepa`. כרגע במסלול Free.
- לפרופיל אין עמודת email: מצטרפים ל-`auth.users` לפי `id`.
- שינוי סכמה: קובץ SQL חדש או עדכון idempotent (`if not exists`, `create or replace`) ב-`db/`, ותיאור בקצרה ב-PR. לא להריץ DDL על הפרויקט בלי אישור.
- `matches.status`: `new` (מעל `min_score`), `filtered` (מתחת), ושאר הסטטוסים שהמשתמשת קובעת בלוח.

## הלוח (`web/`)
- JavaScript נקי, בלי build. RTL, עברית, גופן Rubik, ערכת צבעים כהה כברירת מחדל (`color-scheme: dark`).
- העיצוב מבוסס על "לוח חיפוש עבודה" המקורי של גיטי: כותרת כחולה כהה (`#0b1f4b`), לשוניות עם מספר גדול, כרטיסים, צבע הדגשה `#c90d54`.
- הפרופיל בארבעה שלבים: פרטים אישיים, קורות חיים, תפקידים (עם הצעות לפי קורות החיים), העדפות חיפוש.
- הצעת תפקידים מיידית בדפדפן היא התאמת מילות מפתח מול `search_terms`, לא AI. הצעה של AI מגיעה מ-`suggest_roles` (עם `roles_source='cv'`).
- לפני PR שמשנה את הלוח: לבדוק בתצוגה מקומית (שרת סטטי ו-stub של Supabase), ולצרף צילום מסך.

## החלטות מוצר שלא משנים בלי לשאול
- אין הגשה במייל.
- לא ממלאים אוטומטית ב-LinkedIn, ולא שולפים משרות מ-LinkedIn.
- לא פותחים דפים של Jobify (תנאי השימוש אוסרים איסוף אוטומטי).
- משרה נכנסת רק עם קישור ישיר למשרה בודדת, לא לדף חיפוש או לדף קטגוריה.
- הגשה תמיד אחרי אישור של המשתמשת.

## משימות
המשימות מנוהלות ב-GitHub Issues. בתחילת סשן: `gh issue list`, לבחור את מה שגיטי ביקשה, ולסגור את ה-Issue ב-PR (`Closes #N`).
