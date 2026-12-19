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
  // נכנסה למאגר ב-48 השעות האחרונות
  const fresh = (j) => j.first_seen && Date.now() - new Date(j.first_seen) < 1728e5;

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
        <p class="added">${fresh(j) ? '<b>חדשה בשוק</b> · ' : ''}נכנסה למאגר: ${esc(day(j.first_seen))}${j.posted ? ' · פורסמה: ' + esc(j.posted) : ''}</p></div>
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
    $('tabs').innerHTML = TABS.map(([k, n, s]) => `<button data-t="${k}" aria-pressed="${k === tab}"><b>${s ? rows.filter((r) => s.includes(r.status)).length : '&nbsp;'}</b>${n}</button>`).join('');
    const def = TABS.find((t) => t[0] === tab);
    $('profile').hidden = tab !== 'profile';
    if (profileData) { const show = tab !== 'profile' && profileData.roles_source === 'cv' && (profileData.roles || []).length; $('cvRoles').style.display = show ? 'flex' : 'none'; }
    $('bar').hidden = tab === 'profile';
    if (tab === 'profile') { $('list').innerHTML = ''; $('empty').hidden = true; return; }
    const q = $('q').value.trim().toLowerCase(), pl = $('place').value, byDate = $('sort').value === 'date';
    const inTab = rows.filter((r) => def[2].includes(r.status));
    const show = inTab
      .filter((r) => { const j = r.jobs || {}; return (!q || [j.title, j.company, j.city].join(' ').toLowerCase().includes(q)) && (!pl || j.hybrid === 'yes'); })
      .sort((a, b) => (byDate ? String((b.jobs || {}).first_seen || '').localeCompare(String((a.jobs || {}).first_seen || '')) : 0) || (b.score ?? 0) - (a.score ?? 0));
    $('list').innerHTML = show.map(card).join('');
    $('empty').hidden = show.length > 0;
    $('empty').textContent = inTab.length ? 'אין כאן משרות שמתאימות לסינון.' : rows.length ? 'אין כאן משרות כרגע.' : 'עדיין אין משרות. הסוכן סורק כמה פעמים ביום, אחרי שהפרופיל מולא.';
  }

  $('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { tab = b.dataset.t; draw(); } };
  $('q').oninput = draw; $('place').onchange = draw; $('sort').onchange = draw;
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
  const LISTS = ['areas', 'exclude_companies'];
  let profileData = null;
  function drawCvBanner() {
    const d = profileData, show = d && d.roles_source === 'cv' && (d.roles || []).length;
    $('cvRoles').hidden = !show;
    $('cvRoles').style.display = show ? 'flex' : 'none';
    if (show) $('cvRolesTxt').innerHTML = '<b>לפי קורות החיים שלך אנחנו מחפשים:</b> ' + esc(d.roles.join(', ')) + '. מתאים לך?';
  }
  $('cvRolesOk').onclick = async () => {
    const { error } = await sb.from('profiles').update({ roles_source: 'user' }).eq('id', user.id);
    if (error) return toast('השמירה נכשלה');
    profileData.roles_source = 'user'; drawCvBanner(); toast('מעולה, ממשיכים לחפש לפי התפקידים האלה.');
  };
  $('cvRolesEdit').onclick = () => { tab = 'profile'; draw(); $('rolePick').scrollIntoView({ behavior: 'smooth' }); };
  let ROLES = [];
  async function loadRoles(selected) {
    const { data, error } = await sb.from('roles').select('id,category,label,search_terms').order('sort');
    if (error) { $('roleCats').textContent = 'לא הצלחתי לטעון את רשימת התפקידים.'; return; }
    ROLES = data || [];
    const cats = [...new Set(ROLES.map((r) => r.category))];
    $('roleCats').classList.remove('meta');
    $('roleCats').innerHTML = cats.map((c) => {
      const rs = ROLES.filter((r) => r.category === c);
      const n = rs.filter((r) => selected.includes(r.id)).length;
      return `<details${n ? ' open' : ''}><summary>${esc(c)}${n ? ' (' + n + ')' : ''}</summary><div class="chips">${rs.map((r) =>
        `<label><input type="checkbox" value="${r.id}"${selected.includes(r.id) ? ' checked' : ''}>${esc(r.label)}</label>`).join('')}</div></details>`;
    }).join('');
    countRoles();
    drawSuggest();
  }

  // ---------- הצעות תפקידים לפי קורות החיים ----------
  // אם הסוכן כבר הציע (roles_source='cv'), מציגים את ההצעות שלו. אחרת מציעים מיד לפי מונחי החיפוש שמופיעים בקורות החיים.
  const compact = (t) => String(t || '').toLowerCase().replace(/[\s\-.\/_]+/g, '');
  function localSuggest(cv) {
    const text = compact(cv);
    if (text.length < 40) return [];
    return ROLES.map((r) => {
      const terms = [r.label, ...(r.search_terms || [])].flatMap((t) => [t, t.replace(/\/(ית|ת|ה)\b/g, '$1'), t.replace(/\/(ית|ת|ה)\b/g, '')]);
      const hits = new Set(terms.map(compact).filter((t) => t.length > 2 && text.includes(t))).size;
      return { r, hits };
    }).filter((x) => x.hits).sort((a, b) => b.hits - a.hits).slice(0, 5).map((x) => x.r.id);
  }
  function drawSuggest() {
    const box = $('roleSuggest');
    if (!ROLES.length) return;
    const byAgent = profileData && profileData.roles_source === 'cv' && (profileData.role_ids || []).length;
    const ids = byAgent ? profileData.role_ids : localSuggest($('profile').cv_text.value);
    // כשעוד לא נבחר אף תפקיד, מסמנים את ההצעות מראש; היא יכולה להסיר
    if (ids.length && !pickedRoles().length) ids.forEach((id) => { const m = $('roleCats').querySelector(`input[value="${id}"]`); if (m) { m.checked = true; m.closest('details').open = true; } });
    countRoles();
    const picked = new Set(pickedRoles());
    box.hidden = !ids.length;
    $('roleHelp').hidden = !!ids.length;
    if (!ids.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<b>${byAgent ? 'הסוכן הציע לפי קורות החיים שלך:' : 'לפי קורות החיים שלך, אלה התפקידים שמתאימים:'}</b>
      <div class="chips">${ids.map((id) => ROLES.find((r) => r.id === id)).filter(Boolean).map((r) =>
        `<label><input type="checkbox" data-sug="${r.id}"${picked.has(r.id) ? ' checked' : ''}>${esc(r.label)}</label>`).join('')}</div>
      <span class="meta" style="font-size:14px">אפשר לסמן ולהסיר, ולהוסיף תפקידים מהרשימה המלאה למטה.</span>`;
  }
  $('roleSuggest').addEventListener('change', (e) => {
    const id = e.target.dataset.sug; if (!id) return;
    const main = $('roleCats').querySelector(`input[value="${id}"]`);
    if (main) { main.checked = e.target.checked; main.closest('details').open = true; }
    countRoles();
  });
  $('profile').cv_text.addEventListener('change', drawSuggest);
  const pickedRoles = () => [...$('roleCats').querySelectorAll('input:checked')].map((x) => Number(x.value));
  function countRoles() { const n = pickedRoles().length; $('roleCount').textContent = n ? `(נבחרו ${n})` : ''; }
  $('roleCats').addEventListener('change', (e) => {
    countRoles();
    const s = $('roleSuggest').querySelector(`input[data-sug="${e.target.value}"]`);
    if (s) s.checked = e.target.checked;
  });
  async function loadProfile() {
    const { data } = await sb.from('profiles').select('*').eq('id', user.id).single();
    if (!data) return;
    const f = $('profile');
    ['full_name', 'phone', 'city', 'must_have', 'cv_text', ...LISTS].forEach((k) => {
      f[k].value = LISTS.includes(k) ? (data[k] || []).join(', ') : data[k] || '';
    });
    const ids = data.role_ids || [];
    profileData = data;
    drawCvBanner();
    // פרופיל ישן שהוקלד כטקסט חופשי עובר לשדה "אחר"
    f.roles_other.value = data.roles_other || (!ids.length && (data.roles || []).length ? data.roles.join(', ') : '');
    loadRoles(ids);
    $('who').textContent = data.full_name ? 'שלום ' + data.full_name : user.email;
    showCv(data);
    if (!(data.role_ids || []).length && !data.roles_other && !(data.roles || []).length && !data.cv_text) { tab = 'profile'; toast('כדי להתחיל, להעלות קורות חיים או לבחור תפקידים, ולשמור.'); }
  }
  // ---------- קובץ קורות חיים ----------
  const PDFJS = new URL('vendor/', location.href).href;  // pdf.js 4.10.38, נכלל ב-repo
  const MAMMOTH = 'vendor/mammoth.browser.min.js';  // mammoth 1.8.0
  const loadScript = (src) => new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = bad; document.head.appendChild(s); });

  async function extractText(file) {
    const buf = await file.arrayBuffer();
    if (/\.pdf$/i.test(file.name)) {
      const pdfjs = await import(PDFJS + 'pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
      const pdf = await pdfjs.getDocument({ data: buf }).promise;
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const c = await (await pdf.getPage(i)).getTextContent();
        pages.push(c.items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join(''));
      }
      return pages.join('\n').replace(/[ \t]+/g, ' ').trim();
    }
    if (!window.mammoth) await loadScript(MAMMOTH);
    return (await window.mammoth.extractRawText({ arrayBuffer: buf })).value.trim();
  }

  async function showCv(p) {
    if (!p || !p.cv_file_path) return;
    const { data } = await sb.storage.from('cvs').createSignedUrl(p.cv_file_path, 3600);
    $('cvStatus').innerHTML = 'קובץ שמור: ' + (data ? `<a href="${esc(data.signedUrl)}" target="_blank" rel="noopener">${esc(p.cv_file_name)}</a>` : esc(p.cv_file_name));
  }

  $('cvFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return toast('הקובץ גדול מ-5MB.');
    if (!/\.(pdf|docx)$/i.test(file.name)) return toast('אפשר להעלות PDF או Word (docx).');
    $('cvStatus').textContent = 'מעלה…';
    const path = `${user.id}/cv-${Date.now()}.${file.name.split('.').pop().toLowerCase()}`;
    const up = await sb.storage.from('cvs').upload(path, file, { contentType: file.type || undefined });
    if (up.error) { $('cvStatus').textContent = 'ההעלאה נכשלה: ' + up.error.message; return; }
    const old = (await sb.from('profiles').select('cv_file_path').eq('id', user.id).single()).data;
    let text = '';
    try { text = await extractText(file); } catch (err) { console.error(err); }
    const upd = { cv_file_path: path, cv_file_name: file.name };
    if (text) { upd.cv_text = text; $('profile').cv_text.value = text; drawSuggest(); }
    else $('cvTextBox').open = true;
    const { error } = await sb.from('profiles').update(upd).eq('id', user.id);
    if (error) { $('cvStatus').textContent = 'השמירה נכשלה: ' + error.message; return; }
    if (old && old.cv_file_path && old.cv_file_path !== path) sb.storage.from('cvs').remove([old.cv_file_path]);
    await showCv(upd);
    toast(text ? 'קורות החיים נשמרו והטקסט חולץ. כדאי לעבור על הטקסט ולתקן אם צריך.' : 'הקובץ נשמר, אבל לא הצלחתי לחלץ ממנו טקסט. אפשר להדביק את הטקסט ידנית.');
    e.target.value = '';
  };

  $('profile').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, v = {};
    ['full_name', 'phone', 'city', 'must_have', 'cv_text'].forEach((k) => (v[k] = f[k].value.trim() || null));
    LISTS.forEach((k) => (v[k] = f[k].value.split(/[,،]/).map((x) => x.trim()).filter(Boolean)));
    v.role_ids = pickedRoles();
    v.roles_other = f.roles_other.value.trim() || null;
    const other = (v.roles_other || '').split(/[,،]/).map((x) => x.trim()).filter(Boolean);
    v.roles = [...ROLES.filter((r) => v.role_ids.includes(r.id)).map((r) => r.label), ...other];
    if (!v.roles.length && !v.cv_text) return toast('צריך לבחור תפקיד, או להעלות קורות חיים ואז הסוכן יציע תפקידים.');
    v.roles_source = 'user';
    const { error } = await sb.from('profiles').update(v).eq('id', user.id);
    if (error) return toast('השמירה נכשלה: ' + error.message);
    profileData = Object.assign(profileData || {}, v); drawCvBanner();
    toast(v.roles.length ? 'הפרופיל נשמר. הסוכן ישתמש בו בסריקה הבאה.' : 'נשמר. בסריקה הבאה הסוכן יציע תפקידים לפי קורות החיים שלך, ותוכלי לאשר או לשנות.');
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
