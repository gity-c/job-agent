# job-agent – פיילוט

סוכן שסורק משרות 5 פעמים ביום, מתאים אותן לכל משתמשת, ומנהל את ההגשה בלוח אישי.

```
GitHub Actions (5×ביום, לא בשבת) → agent/scan.py + Claude API → Supabase
                                                                  ↑
                                  web/ (הלוח של המשתמשת) ← תוסף "עוזרת הגשה" ממלא את טופס ההגשה
```

| תיקייה | מה יש בה |
|---|---|
| `db/schema.sql` | הטבלאות, RLS והרשאות. מריצים פעם אחת ב-Supabase |
| `db/ingest.sql` | פונקציית קליטת סריקה ידנית |
| `db/roles.sql` | רשימת התפקידים המובנית ומונחי החיפוש שלהם |
| `agent/` | סוכן הסריקה וההתאמה (Python) |
| `web/` | לוח המשתמשת: אתר סטטי, מתפרסם ב-GitHub Pages |
| `extension/` | תוסף Chrome להגשה |
| `.github/workflows/` | תזמון הסריקות ופרסום הלוח |

---

## הקמה – צעד אחר צעד

### 1. Supabase
1. ב-Supabase: **SQL Editor ← New query**, להדביק את כל התוכן של `db/schema.sql` וללחוץ **Run**. צריך להופיע "Success".
2. **Project Settings ← API** (או **API Keys**). להעתיק שלושה ערכים, ולשמור אותם אצלך בלבד:
   - **Project URL**
   - **anon public** (נקרא גם Publishable key). מפתח ציבורי, מיועד לדפדפן.
   - **service_role** (נקרא גם Secret key). **סודי.** רק ל-GitHub Secrets, לעולם לא באתר ולא בצ'אט.

### 2. Claude API
ב-platform.claude.com: **API Keys ← Create Key**. לשמור אצלך. ב-**Limits** להגדיר תקרת הוצאה חודשית, למשל $100.

### 3. GitHub – סודות לסורק
ב-repository: **Settings ← Secrets and variables ← Actions ← New repository secret**. ליצור שלושה:

| Name | Value |
|---|---|
| `SUPABASE_URL` | ה-Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | מפתח ה-service_role |
| `ANTHROPIC_API_KEY` | מפתח ה-Claude API |

### 4. GitHub Pages – הלוח
1. לערוך את `web/config.js` ישירות ב-GitHub (סמל העיפרון) ולהכניס את ה-Project URL ואת ה-anon key. שני אלה ציבוריים.
2. **Settings ← Pages ← Source: GitHub Actions**.
3. **Actions ← פרסום לוח המשתמשות ← Run workflow**. בסיום תופיע כתובת הלוח, משהו כמו `https://<user>.github.io/job-agent/`.

> GitHub Pages בחינם עובד רק ב-repository ציבורי. אין בקוד שום סוד, כי כל המפתחות ב-Secrets, אז זה בטוח לפיילוט. אם רוצים repository פרטי, צריך GitHub Pro או אחסון אחר.

### 5. חיבור הלוח להתחברות
ב-Supabase: **Authentication ← URL Configuration**:
- **Site URL:** כתובת הלוח מסעיף 4
- **Redirect URLs:** אותה כתובת

### 6. הזמנת המשתמשת הראשונה
1. ב-Supabase: **Authentication ← Users ← Invite user** ← המייל שלה. פרופיל ריק נוצר לה אוטומטית.
2. היא נכנסת ללוח, מבקשת קישור כניסה במייל, ממלאת **הפרופיל שלי** (תפקידים, אזורים, דרישות, טקסט קורות החיים) ושומרת.
3. מתקינה את התוסף מתיקיית `extension/` (הוראות ב-`extension/README.txt`).

### 6א. מצב בדיקה ידנית (בלי Claude API)
להריץ פעם אחת ב-SQL Editor את `db/ingest.sql`. מעכשיו Claude בצ'אט מחפש משרות ומכין קובץ SQL,
מדביקים אותו ב-SQL Editor ולוחצים Run, והמשרות מופיעות בלוח. הכלי שמכין את הקובץ: `agent/make_ingest_sql.py`.

### 7. סריקה אוטומטית (כשמוסיפים מפתח Claude API)
**Actions ← סריקת משרות ← Run workflow** (אפשר לסמן גם בדיקת סגירה). אחרי כמה דקות המשרות מופיעות בלוח שלה. מכאן הסריקה רצה לבד: ראשון–חמישי 5 פעמים ביום, בשישי עד הצהריים, ובמוצאי שבת. היא לא רצה בשבת.

---

## מעקב
- **ריצות:** טבלת `scan_runs` ב-Supabase (Table Editor), ולוג מלא בלשונית Actions.
- **עלויות:** `select kind, sum(cost_usd) from usage_ledger group by kind;`
- **החלפת מודל:** משתני `SEARCH_MODEL` / `MATCH_MODEL` ב-`.github/workflows/scan.yml`. ברירת המחדל: Sonnet 5.5 לחיפוש, Haiku 5.5 להתאמה.
- **אם הסריקה נכשלת בשגיאה על `web_search`:** ייתכן שגרסת הכלי התעדכנה. מגדירים `WEB_SEARCH_TOOL` לגרסה העדכנית מתיעוד Claude API.
