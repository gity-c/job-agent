// לוח המשרות – צד המשתמשת. עובד עם anon key; ה-RLS ב-DB מבטיח שכל אחת רואה רק את שלה.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cfg = window.APP_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    $('who').textContent = 'חסרות הגדרות חיבור (config.js).';
    return;
  }
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  const ST = { new: 'חדשה', approved: 'מאושרת להגשה', submitted: 'הוגש', contact: 'פנו אליי', interview: 'ריאיון', offer: 'הצעה', declined: 'נדחה', skip: 'לא מתאים', closed: 'המשרה נסגרה', filtered: 'סוננה' };
  const LV = { high: 'התאמה גבוהה', medium: 'התאמה בינונית', low: 'התאמה נמוכה' };
  const HY = { yes: 'היברידי', no: 'לא היברידי', unknown: '' };
  const TABS = [
    ['new', 'חדשות', ['new']],
    ['ok', 'להגשה', ['approved']],
    ['run', 'בתהליך', ['submitted', 'contact', 'interview', 'offer']],
    ['end', 'נסגרו', ['declined', 'skip', 'closed']],
    ['filtered', 'סוננו', ['filtered']],
    ['profile', 'הפרופיל שלי', null],
  ];
  let user = null, rows = [], events = [], tab = 'new', timer;

  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(timer); timer = setTimeout(() => (t.hidden = true), 5000);
  }
  const day = (t) => (t ? new Date(t).toLocaleDateString('he-IL') : '');

  // ---------- כניסה ----------
  $('sendLink').onclick = async () => {
    const email = $('email').value.trim();
    if (!email) return;
    $('sendLink').disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
    $('sendLink').disabled = false;
    $('loginMsg').hidden = false;
    $('loginMsg').textContent = !error ? 'נשלח קישור למייל. לפתוח אותו מהמחשב הזה.'
      : /rate|limit|seconds/i.test(error.message) ? 'נשלחו יותר מדי מיילים בזמן קצר. לנסות שוב בעוד כמה דקות.'
      : /signups not allowed|not found|not allowed/i.test(error.message) ? 'המייל הזה עוד לא הוזמן לפיילוט. לפנות לגיטי.'
      : 'לא הצלחתי לשלוח (' + error.message + ').';
  };
  $('pwLogin').onclick = async () => {
    const email = $('email').value.trim(), password = $('password').value;
    if (!email || !password) return;
    $('pwLogin').disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email, password });
    $('pwLogin').disabled = false;
    if (!error) return location.reload();
    $('loginMsg').hidden = false;
    $('loginMsg').textContent = /confirm/i.test(error.message) ? 'החשבון עוד לא אושר. לפנות לגיטי.'
      : /invalid/i.test(error.message) ? 'המייל או הסיסמה לא נכונים.' : 'הכניסה נכשלה (' + error.message + ').';
  };
  $('logout').onclick = async () => { await sb.auth.signOut(); location.reload(); };

  // ---------- נתונים ----------
  async function load() {
    const { data, error } = await sb.from('matches')
      .select('job_id,score,level,why,gaps,status,agent_note,created_at,jobs(id,title,company,city,hybrid,summary,posted,first_seen,status,postings(url,source))')
      .eq('user_id', user.id).order('created_at', { ascending: false });
    if (error) { toast('שגיאה בטעינה: ' + error.message); return; }
    rows = data || [];
    const ev = await sb.from('events').select('job_id,at,text').eq('user_id', user.id).order('at', { ascending: false }).limit(500);
    events = ev.data || [];
    draw();
  }

  async function setStatus(jobId, status, note) {
    const { error } = await sb.from('matches').update({ status }).eq('user_id', user.id).eq('job_id', jobId);
    if (error) return toast('השמירה נכשלה: ' + error.message);
    await logEvent(jobId, note || 'סטטוס: ' + ST[status]);
    const r = rows.find((x) => x.job_id === jobId); if (r) r.status = status;
    draw(); toast('עודכן: ' + ST[status]);
  }
  async function logEvent(jobId, text) {
    const { error } = await sb.from('events').insert({ user_id: user.id, job_id: jobId, text });
    if (!error) events.unshift({ job_id: jobId, at: new Date().toISOString(), text });
  }

  // ---------- תצוגה ----------
  function card(r) {
    const j = r.jobs || {};
    const posts = (j.postings || []).filter((p) => /^https:\/\//.test(p.url));
    const evs = events.filter((e) => e.job_id === r.job_id);
    const st = r.status;
    let actions = '';
    if (st === 'new') actions = `<button class="go" data-s="approved">לאשר להגשה</button><button data-s="skip">לא מתאים</button>`;
    if (st === 'approved') actions = `<button class="go" data-open="1">פתחי והגישי</button><button data-s="submitted">הגשתי</button><button data-s="skip">לא מתאים</button>`;
    if (['submitted', 'contact', 'interview', 'offer'].includes(st)) actions = `<select data-sel="1" aria-label="סטטוס">${['submitted', 'contact', 'interview', 'offer', 'declined'].map((k) => `<option value="${k}"${k === st ? ' selected' : ''}>${ST[k]}</option>`).join('')}</select>`;
    if (['skip', 'filtered'].includes(st)) actions = `<button data-s="new">להחזיר לחדשות</button>`;
    return `<article data-id="${r.job_id}">
      <div class="top"><div><h2>${esc(j.title)}</h2>
        <p class="meta">${esc([j.company, j.city, HY[j.hybrid]].filter(Boolean).join(' · '))}</p>
        <p class="meta" style="font-size:14px">נכנסה למאגר: ${esc(day(j.first_seen))}${j.posted ? ' · פורסמה: ' + esc(j.posted) : ''}</p></div>
        ${LV[r.level] ? `<span class="lvl ${r.level}">${LV[r.level]}${r.score != null ? ' · ' + r.score : ''}</span>` : ''}</div>
      ${j.status === 'closed' ? '<p class="warn">נראה שהמשרה ירדה מהאוויר.</p>' : ''}
      ${r.why ? `<p><b>למה כן:</b> ${esc(r.why)}</p>` : ''}${r.gaps ? `<p><b>לשים לב:</b> ${esc(r.gaps)}</p>` : ''}
      ${j.summary ? `<p class="meta">${esc(j.summary)}</p>` : ''}
      ${posts.length ? `<div class="src"><span class="meta">פורסמה ב:</span>${posts.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.source || 'קישור')}</a>`).join('')}</div>` : ''}
      ${st === 'approved' ? '<p class="hint">בדף שנפתח: ללחוץ על "עוזרת הגשה" ← "מלאי את הטופס", לבדוק, לשלוח, ולחזור לכאן ללחוץ "הגשתי".</p>' : ''}
      <form class="note"><input name="note" placeholder="הערה לסוכן, למשל: להדגיש ניסיון בהנהלת חשבונות" value="${esc(r.agent_note)}"><button>שמירת הערה</button></form>
      <div class="act">${actions}</div>
      ${evs.length ? `<details><summary>היסטוריה (${evs.length})</summary><ul>${evs.map((e) => `<li>${esc(day(e.at))}: ${esc(e.text)}</li>`).join('')}</ul></details>` : ''}
    </article>`;
  }

  function draw() {
    $('tabs').innerHTML = TABS.map(([k, n, s]) => `<button data-t="${k}" aria-pressed="${k === tab}"><b>${s ? rows.filter((r) => s.includes(r.status)).length : '·'}</b>${n}</button>`).join('');
    const def = TABS.find((t) => t[0] === tab);
    $('profile').hidden = tab !== 'profile';
    if (tab === 'profile') { $('list').innerHTML = ''; $('empty').hidden = true; return; }
    const show = rows.filter((r) => def[2].includes(r.status)).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    $('list').innerHTML = show.map(card).join('');
    $('empty').hidden = show.length > 0;
    $('empty').textContent = rows.length ? 'אין כאן משרות כרגע.' : 'עדיין אין משרות. הסוכן סורק כמה פעמים ביום, אחרי שהפרופיל מולא.';
  }

  $('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { tab = b.dataset.t; draw(); } };
  $('list').addEventListener('click', async (e) => {
    const art = e.target.closest('article'); if (!art) return;
    const id = Number(art.dataset.id);
    const s = e.target.closest('[data-s]');
    if (s) return setStatus(id, s.dataset.s);
    if (e.target.closest('[data-open]')) {
      const r = rows.find((x) => x.job_id === id);
      const url = ((r.jobs || {}).postings || []).map((p) => p.url).find((u) => /^https:\/\//.test(u));
      if (url) { window.open(url, '_blank', 'noopener'); await logEvent(id, 'נפתח להגשה'); draw(); }
    }
  });
  $('list').addEventListener('change', (e) => {
    if (e.target.dataset.sel) setStatus(Number(e.target.closest('article').dataset.id), e.target.value);
  });
  $('list').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = Number(e.target.closest('article').dataset.id);
    const note = e.target.note.value.trim();
    const { error } = await sb.from('matches').update({ agent_note: note || null }).eq('user_id', user.id).eq('job_id', id);
    if (error) return toast('השמירה נכשלה');
    const r = rows.find((x) => x.job_id === id); if (r) r.agent_note = note;
    toast('ההערה נשמרה');
  });

  // ---------- פרופיל ----------
  const LISTS = ['roles', 'areas', 'exclude_companies'];
  async function loadProfile() {
    const { data } = await sb.from('profiles').select('*').eq('id', user.id).single();
    if (!data) return;
    const f = $('profile');
    ['full_name', 'phone', 'city', 'must_have', 'cv_text', ...LISTS].forEach((k) => {
      f[k].value = LISTS.includes(k) ? (data[k] || []).join(', ') : data[k] || '';
    });
    $('who').textContent = data.full_name ? 'שלום ' + data.full_name : user.email;
    if (!(data.roles || []).length) { tab = 'profile'; toast('כדי להתחיל, למלא תפקידים ואזורים ולשמור.'); }
  }
  $('profile').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, v = {};
    ['full_name', 'phone', 'city', 'must_have', 'cv_text'].forEach((k) => (v[k] = f[k].value.trim() || null));
    LISTS.forEach((k) => (v[k] = f[k].value.split(/[,،]/).map((x) => x.trim()).filter(Boolean)));
    const { error } = await sb.from('profiles').update(v).eq('id', user.id);
    toast(error ? 'השמירה נכשלה: ' + error.message : 'הפרופיל נשמר. הסוכן ישתמש בו בסריקה הבאה.');
  };

  // ---------- התחלה ----------
  (async () => {
    const { data } = await sb.auth.getSession();
    user = data.session && data.session.user;
    if (!user) { $('login').hidden = false; $('who').textContent = 'פיילוט'; return; }
    $('logout').hidden = false;
    $('who').textContent = user.email;
    await loadProfile();
    await load();
  })();
})();
