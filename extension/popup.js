// עוזרת הגשה – פיילוט
// כל המידע נשמר ב-chrome.storage.local, במחשב של המשתמשת בלבד.

const $ = (id) => document.getElementById(id);
const FIELDS = ['firstName', 'lastName', 'email', 'phone', 'city', 'cover'];
const BLOCKED_HOSTS = [/(^|\.)linkedin\.com$/i];

// ---------- לשוניות ----------
document.querySelectorAll('nav button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((x) => x.setAttribute('aria-selected', x === b));
    document.querySelectorAll('section').forEach((s) => (s.hidden = s.id !== 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'log') drawLog();
  });
});

function setStatus(el, text, kind) {
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

// ---------- פרופיל ----------
async function loadProfile() {
  const { profile = {}, cv = null } = await chrome.storage.local.get(['profile', 'cv']);
  FIELDS.forEach((k) => ($(k).value = profile[k] || ''));
  setStatus($('cvStatus'), cv ? 'קובץ שמור: ' + cv.name : 'עדיין לא נשמר קובץ.', cv ? 'ok' : '');
  return { profile, cv };
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

$('saveBtn').addEventListener('click', async () => {
  const profile = {};
  FIELDS.forEach((k) => (profile[k] = $(k).value.trim()));
  const toSave = { profile };
  const f = $('cvFile').files[0];
  if (f) {
    if (f.size > 5 * 1024 * 1024) return setStatus($('cvStatus'), 'הקובץ גדול מ-5MB. כדאי לשמור גרסה קטנה יותר.', 'warn');
    toSave.cv = { name: f.name, type: f.type || 'application/octet-stream', data: await readFile(f) };
  }
  try {
    await chrome.storage.local.set(toSave);
    $('cvFile').value = '';
    await loadProfile();
    setStatus($('cvStatus'), ($('cvStatus').textContent || '') + '\nהפרטים נשמרו.', 'ok');
  } catch (e) {
    setStatus($('cvStatus'), 'השמירה נכשלה: ' + e.message, 'warn');
  }
});

// ---------- מילוי ----------
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

$('fillBtn').addEventListener('click', async () => {
  const { profile, cv } = await loadProfile();
  if (!profile.email && !profile.firstName) {
    return setStatus($('fillStatus'), 'קודם ממלאים את "הפרטים שלי" ושומרים.', 'warn');
  }
  const tab = await activeTab();
  let host = '';
  try { host = new URL(tab.url).hostname; } catch (e) {}
  if (!/^https?:/.test(tab.url || '')) {
    return setStatus($('fillStatus'), 'אפשר למלא רק בדפי אתרים רגילים.', 'warn');
  }
  if (BLOCKED_HOSTS.some((r) => r.test(host))) {
    return setStatus($('fillStatus'), 'ב-LinkedIn התוסף לא ממלא אוטומטית, כדי לשמור על החשבון שלך. אפשר להגיש שם ידנית.', 'warn');
  }
  $('fillBtn').disabled = true;
  setStatus($('fillStatus'), 'ממלאת…');
  let results = [];
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: fillPage,
      args: [profile, cv],
    });
  } catch (e) {
    try {
      results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fillPage, args: [profile, cv] });
    } catch (e2) {
      $('fillBtn').disabled = false;
      return setStatus($('fillStatus'), 'לא הצלחתי לגשת לדף הזה: ' + e2.message, 'warn');
    }
  }
  $('fillBtn').disabled = false;
  const NAMES = { firstName: 'שם פרטי', lastName: 'שם משפחה', fullName: 'שם מלא', email: 'מייל', phone: 'טלפון', city: 'עיר', cover: 'נוסח פנייה' };
  const filled = new Set();
  let files = 0;
  results.forEach((r) => {
    const v = r && r.result;
    if (!v) return;
    v.filled.forEach((k) => filled.add(k));
    files += v.files;
  });
  if (!filled.size && !files) {
    return setStatus($('fillStatus'), 'לא מצאתי בדף הזה שדות למילוי.\nאם יש כפתור "הגשת מועמדות" שפותח טופס, לפתוח אותו ולנסות שוב.', 'warn');
  }
  const lines = [];
  if (filled.size) lines.push('מולאו: ' + [...filled].map((k) => NAMES[k] || k).join(', '));
  lines.push(files ? 'קורות החיים צורפו.' : cv ? 'לא מצאתי שדה לצירוף קובץ. אם יש, לצרף ידנית.' : 'לא נשמר קובץ קורות חיים.');
  lines.push('המסומנים במסגרת ורודה. לבדוק ולשלוח.');
  setStatus($('fillStatus'), lines.join('\n'), 'ok');
});

// ---------- יומן הגשות ----------
$('markBtn').addEventListener('click', async () => {
  const tab = await activeTab();
  const { log = [] } = await chrome.storage.local.get('log');
  log.unshift({ title: tab.title || '', url: tab.url || '', date: new Date().toISOString() });
  await chrome.storage.local.set({ log: log.slice(0, 500) });
  setStatus($('fillStatus'), 'ההגשה נרשמה ביומן. בהצלחה!', 'ok');
});

async function drawLog() {
  const { log = [] } = await chrome.storage.local.get('log');
  const ul = $('logList');
  ul.textContent = '';
  if (!log.length) {
    const li = document.createElement('li');
    li.textContent = 'עדיין אין הגשות רשומות.';
    ul.appendChild(li);
    return;
  }
  log.forEach((x) => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.textContent = x.title || x.url;
    if (/^https?:/.test(x.url)) { a.href = x.url; a.target = '_blank'; a.rel = 'noopener'; }
    const s = document.createElement('span');
    s.textContent = new Date(x.date).toLocaleString('he-IL');
    li.append(a, s);
    ul.appendChild(li);
  });
}

$('exportBtn').addEventListener('click', async () => {
  const { log = [] } = await chrome.storage.local.get('log');
  const q = (v) => {
    v = String(v ?? '');
    if (/^[=+\-@]/.test(v)) v = "'" + v;
    return '"' + v.replace(/"/g, '""') + '"';
  };
  const rows = [['תאריך', 'משרה', 'קישור'], ...log.map((x) => [new Date(x.date).toLocaleString('he-IL'), x.title, x.url])];
  const blob = new Blob(['\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'הגשות.csv';
  a.click();
});

$('clearBtn').addEventListener('click', async () => {
  if (!confirm('למחוק את כל רשימת ההגשות?')) return;
  await chrome.storage.local.set({ log: [] });
  drawLog();
});

loadProfile();

// ---------- הפונקציה שרצה בתוך דף המשרה ----------
// חייבת להיות עצמאית לגמרי: Chrome מעתיק אותה לדף בלי שאר הקובץ.
function fillPage(profile, cv) {
  const norm = (s) => (s || '').toString().toLowerCase().replace(/\s+/g, ' ');
  const SKIP = /password|סיסמ|search|חיפוש|captcha|coupon|קופון|credit|כרטיס אשראי|ת\.?\s?ז|תעודת זהות|id.?number|\bid\b|user.?name|שם משתמש|login|company|חברה|employer|ארגון|מעסיק/;
  const RULES = [
    ['email', /e-?mail|מייל|אימייל|דוא"?ל|דואר אלקטרוני/],
    ['phone', /phone|mobile|cell|\btel\b|טלפון|נייד|פלאפון|סלולרי/],
    ['firstName', /first.?name|(^|[^a-z])fname|given.?name|שם פרטי/],
    ['lastName', /last.?name|(^|[^a-z])lname|surname|family.?name|שם משפחה/],
    ['fullName', /full.?name|your.?name|שם מלא|\bname\b|(^|\s)שם(\s|$|:|\*)/],
    ['city', /\bcity\b|\btown\b|עיר|יישוב|ישוב|מקום מגורים|אזור מגורים/],
  ];
  const COVER = /cover|message|letter|comment|note|motivation|about|הודעה|מכתב|הערות|פרטים נוספים|על עצמך|תוכן|פנייה/;
  const CVFILE = /cv|resume|קורות|קו"?ח|file|upload|attach|צרף|צירוף|קובץ/;

  function labelText(el) {
    let t = '';
    if (el.id) {
      try {
        const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (l) t += ' ' + l.innerText;
      } catch (e) {}
    }
    const wrap = el.closest('label');
    if (wrap) t += ' ' + wrap.innerText;
    const ids = el.getAttribute('aria-labelledby');
    if (ids) ids.split(/\s+/).forEach((id) => { const n = document.getElementById(id); if (n) t += ' ' + n.innerText; });
    if (!t.trim()) {
      const prev = el.previousElementSibling;
      if (prev && prev.innerText && prev.innerText.length < 60) t += ' ' + prev.innerText;
    }
    return t;
  }
  const describe = (el) => norm([el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete'), el.title, labelText(el)].join(' '));
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

  function setValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    el.style.outline = '2px solid #c90d54';
    el.style.outlineOffset = '1px';
  }

  const fullName = [profile.firstName, profile.lastName].filter(Boolean).join(' ');
  const values = { email: profile.email, phone: profile.phone, firstName: profile.firstName, lastName: profile.lastName, fullName, city: profile.city };
  const filled = [];

  const inputs = [...document.querySelectorAll('input, textarea')].filter((el) => !el.disabled && !el.readOnly && visible(el));
  for (const el of inputs) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (el.tagName === 'INPUT' && !['text', 'email', 'tel', ''].includes(type)) continue;
    if (el.value && el.value.trim()) continue;
    const d = describe(el);
    if (el.tagName === 'TEXTAREA') {
      if (profile.cover && COVER.test(d) && !SKIP.test(d)) { setValue(el, profile.cover); filled.push('cover'); }
      continue;
    }
    let key = null;
    if (type === 'email') key = 'email';
    else if (type === 'tel') key = 'phone';
    else if (!SKIP.test(d)) {
      for (const [k, re] of RULES) { if (re.test(d)) { key = k; break; } }
    }
    if (key && values[key] && !filled.includes(key)) { setValue(el, values[key]); filled.push(key); }
  }

  let files = 0;
  if (cv && cv.data) {
    const fileInputs = [...document.querySelectorAll('input[type=file]')].filter((el) => !el.disabled && !(el.files && el.files.length));
    const targets = fileInputs.length === 1 ? fileInputs : fileInputs.filter((el) => CVFILE.test(describe(el)));
    if (targets.length) {
      const bin = atob(cv.data.split(',')[1] || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const el = targets[0];
      try {
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], cv.name, { type: cv.type }));
        el.files = dt.files;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        const box = visible(el) ? el : el.parentElement;
        if (box) { box.style.outline = '2px solid #c90d54'; box.style.outlineOffset = '1px'; }
        files = 1;
      } catch (e) {}
    }
  }
  return { filled, files };
}
