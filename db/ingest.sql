-- =====================================================================
-- קליטת סריקה ידנית: Claude מכין קובץ שקורא לפונקציה, ומדביקים אותו ב-SQL Editor.
-- להריץ פעם אחת (אחרי schema.sql).
-- =====================================================================
create or replace function public.ingest_scan(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user     uuid;
  j          jsonb;
  u          text;
  v_job      bigint;
  v_new      boolean;
  v_score    int;
  n_found    int := 0;
  n_new      int := 0;
  n_matches  int := 0;
  n_closed   int := 0;
  n_rows     int;
begin
  select id into v_user from auth.users where lower(email) = lower(p->>'user_email');
  if v_user is null then
    raise exception 'לא נמצאה משתמשת עם המייל %. קודם להזמין אותה ב-Authentication.', p->>'user_email';
  end if;

  for j in select * from jsonb_array_elements(coalesce(p->'jobs', '[]'::jsonb)) loop
    n_found := n_found + 1;

    insert into jobs (content_hash, title, company, city, summary, hybrid, posted)
    values (j->>'content_hash', j->>'title', nullif(j->>'company', ''), nullif(j->>'city', ''),
            j->>'summary', coalesce(nullif(j->>'hybrid', ''), 'unknown'), nullif(j->>'posted', ''))
    on conflict (content_hash) do update
      set last_seen = now(), status = 'open', closed_at = null
    returning id, (xmax = 0) into v_job, v_new;
    if v_new then n_new := n_new + 1; end if;

    for u in select jsonb_array_elements_text(coalesce(j->'urls', '[]'::jsonb)) loop
      insert into postings (job_id, url, source)
      values (v_job, u, split_part(split_part(u, '://', 2), '/', 1))
      on conflict (url) do update set last_seen = now(), job_id = excluded.job_id;
    end loop;

    v_score := (j->>'score')::int;
    insert into matches (user_id, job_id, score, level, why, gaps, status)
    values (v_user, v_job, v_score, j->>'level', j->>'why', j->>'gaps',
            case when v_score >= coalesce((p->>'min_score')::int, 50) then 'new' else 'filtered' end)
    on conflict (user_id, job_id) do nothing;
    get diagnostics n_rows = row_count;
    n_matches := n_matches + n_rows;
  end loop;

  -- משרות שנמצאו סגורות בבדיקה
  for u in select jsonb_array_elements_text(coalesce(p->'closed_urls', '[]'::jsonb)) loop
    update jobs set status = 'closed', closed_at = now(), last_checked = now()
     where id in (select job_id from postings where url = u) and status = 'open';
    get diagnostics n_rows = row_count;
    n_closed := n_closed + n_rows;
    update matches set status = 'closed'
     where job_id in (select job_id from postings where url = u) and status in ('new', 'approved');
  end loop;

  insert into scan_runs (finished_at, queries, jobs_found, jobs_new, matches_new, closed, error)
  values (now(), coalesce((p->>'queries')::int, 0), n_found, n_new, n_matches, n_closed, 'manual');

  return jsonb_build_object('משרות שנמצאו', n_found, 'חדשות במאגר', n_new,
                            'התאמות חדשות', n_matches, 'נסגרו', n_closed);
end $$;

-- רק מה-SQL Editor (בעלת הפרויקט). משתמשות ומשתמשים אנונימיים לא יכולים להריץ.
revoke execute on function public.ingest_scan(jsonb) from public, anon, authenticated;
