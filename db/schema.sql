-- =====================================================================
-- job-agent: סכמת פיילוט ל-Supabase (PostgreSQL)
-- להריץ פעם אחת ב-Supabase: SQL Editor ← New query ← להדביק ← Run
-- =====================================================================

-- ---------- פרופיל משתמשת (שורה אחת לכל משתמשת מחוברת) ----------
create table if not exists public.profiles (
  id                uuid primary key references auth.users(id) on delete cascade,
  full_name         text,
  phone             text,
  city              text,
  roles             text[] not null default '{}',   -- תפקידים מבוקשים: {"מזכירה","הנהלת חשבונות"}
  areas             text[] not null default '{}',   -- אזורים: {"ירושלים","בית שמש"}
  must_have         text,                            -- דרישות בטקסט חופשי: משרה חלקית, שעות סיום...
  exclude_companies text[] not null default '{}',    -- חברות שלא להציג
  cv_text           text,                            -- תוכן קורות החיים כטקסט, לצורך ההתאמה
  active            boolean not null default true,   -- רק פרופילים פעילים נסרקים
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- ---------- מאגר המשרות המשותף ----------
create table if not exists public.jobs (
  id            bigint generated always as identity primary key,
  content_hash  text not null unique,          -- כותרת+חברה+עיר אחרי נרמול: מונע כפילויות בין ריצות ומקורות
  title         text not null,
  company       text,
  city          text,
  summary       text,
  hybrid        text check (hybrid in ('yes','no','unknown')) default 'unknown',
  posted        text,                          -- תאריך הפרסום כפי שהופיע במודעה
  status        text not null default 'open' check (status in ('open','closed')),
  first_seen    timestamptz not null default now(),   -- מתי נכנסה למאגר
  last_seen     timestamptz not null default now(),   -- מתי הופיעה לאחרונה בחיפוש
  last_checked  timestamptz,                          -- בדיקת סגירה אחרונה
  closed_at     timestamptz
);
create index if not exists jobs_status_seen on public.jobs(status, last_seen);

-- ---------- כל מקום שבו משרה פורסמה (אתר, חברת השמה) ----------
create table if not exists public.postings (
  id          bigint generated always as identity primary key,
  job_id      bigint not null references public.jobs(id) on delete cascade,
  source      text,
  url         text not null unique,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);
create index if not exists postings_job on public.postings(job_id);

-- ---------- התאמה של משרה למשתמשת: הלוח האישי ----------
create table if not exists public.matches (
  user_id     uuid   not null references public.profiles(id) on delete cascade,
  job_id      bigint not null references public.jobs(id) on delete cascade,
  score       int  check (score between 0 and 100),
  level       text check (level in ('high','medium','low')),
  why         text,
  gaps        text,
  status      text not null default 'new'
              check (status in ('new','approved','skip','filtered','submitted','contact','interview','offer','declined','closed')),  -- filtered = הסוכן דירג נמוך
  agent_note  text,                                    -- "הערה לסוכן"
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, job_id)
);
create index if not exists matches_user_status on public.matches(user_id, status);

-- ---------- יומן פעולות של המשתמשת ----------
create table if not exists public.events (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references public.profiles(id) on delete cascade,
  job_id   bigint references public.jobs(id) on delete cascade,
  at       timestamptz not null default now(),
  text     text not null
);
create index if not exists events_user on public.events(user_id, at desc);

-- ---------- צריכה ועלויות (לתמחור בהמשך) ----------
create table if not exists public.usage_ledger (
  id             bigint generated always as identity primary key,
  user_id        uuid references public.profiles(id) on delete set null,
  kind           text not null,            -- search / match / tailor
  model          text,
  input_tokens   int,
  output_tokens  int,
  web_searches   int,
  cost_usd       numeric(10,5),
  at             timestamptz not null default now()
);

-- ---------- יומן ריצות הסורק ----------
create table if not exists public.scan_runs (
  id           bigint generated always as identity primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  queries      int,
  jobs_found   int,
  jobs_new     int,
  matches_new  int,
  closed       int,
  error        text
);

-- ---------- updated_at אוטומטי ----------
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_updated on public.profiles;
create trigger profiles_updated before update on public.profiles
  for each row execute function public.set_updated_at();
drop trigger if exists matches_updated on public.matches;
create trigger matches_updated before update on public.matches
  for each row execute function public.set_updated_at();

-- ---------- פרופיל ריק נוצר אוטומטית כשמזמינים משתמשת ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id) values (new.id) on conflict do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- =====================================================================
-- אבטחה: Row Level Security + הרשאות ברמת עמודה
-- הסוכן עובד עם service role ועוקף RLS; המשתמשות עובדות עם anon key + התחברות.
-- =====================================================================
alter table public.profiles     enable row level security;
alter table public.jobs         enable row level security;
alter table public.postings     enable row level security;
alter table public.matches      enable row level security;
alter table public.events       enable row level security;
alter table public.usage_ledger enable row level security;
alter table public.scan_runs    enable row level security;

-- הרשאות בסיס מפורשות (לא תלויות בהגדרת "Grant API access" של הפרויקט)
grant usage on schema public to authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
grant insert on public.events to authenticated;

-- משתמש לא מחובר לא נוגע בכלום
revoke all on all tables in schema public from anon;

-- פרופיל: כל אחת רואה ועורכת רק את שלה, ורק עמודות מותרות
drop policy if exists profiles_own_select on public.profiles;
create policy profiles_own_select on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists profiles_own_update on public.profiles;
create policy profiles_own_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
revoke insert, update, delete on public.profiles from authenticated;
grant update (full_name, phone, city, roles, areas, must_have, exclude_companies, cv_text) on public.profiles to authenticated;

-- התאמות: רואה רק את שלה, ומשנה רק סטטוס והערה לסוכן
drop policy if exists matches_own_select on public.matches;
create policy matches_own_select on public.matches for select to authenticated using (user_id = auth.uid());
drop policy if exists matches_own_update on public.matches;
create policy matches_own_update on public.matches for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke insert, update, delete on public.matches from authenticated;
grant update (status, agent_note) on public.matches to authenticated;

-- משרות ופרסומים: רואה רק משרות שהותאמו לה
drop policy if exists jobs_matched_select on public.jobs;
create policy jobs_matched_select on public.jobs for select to authenticated
  using (exists (select 1 from public.matches m where m.job_id = jobs.id and m.user_id = auth.uid()));
revoke insert, update, delete on public.jobs from authenticated;

drop policy if exists postings_matched_select on public.postings;
create policy postings_matched_select on public.postings for select to authenticated
  using (exists (select 1 from public.matches m where m.job_id = postings.job_id and m.user_id = auth.uid()));
revoke insert, update, delete on public.postings from authenticated;

-- יומן פעולות: קריאה והוספה רק של שלה
drop policy if exists events_own_select on public.events;
create policy events_own_select on public.events for select to authenticated using (user_id = auth.uid());
drop policy if exists events_own_insert on public.events;
create policy events_own_insert on public.events for insert to authenticated with check (user_id = auth.uid());
revoke update, delete on public.events from authenticated;

-- צריכה וריצות: לסוכן בלבד (אין policy = אין גישה למשתמשות)
revoke all on public.usage_ledger, public.scan_runs from authenticated;
