"""גישה ל-Supabase דרך PostgREST, עם service role (עוקף RLS – רק בשרת, לעולם לא בדפדפן)."""
import os
import requests


class DB:
    def __init__(self, url=None, key=None):
        self.base = (url or os.environ["SUPABASE_URL"]).rstrip("/") + "/rest/v1/"
        key = key or os.environ["SUPABASE_SERVICE_ROLE_KEY"]
        self.h = {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}

    def _r(self, method, table, params=None, json=None, prefer=None):
        h = dict(self.h)
        if prefer:
            h["Prefer"] = prefer
        r = requests.request(method, self.base + table, params=params, json=json, headers=h, timeout=30)
        if r.status_code >= 400:
            raise RuntimeError(f"{method} {table} {r.status_code}: {r.text[:500]}")
        return r.json() if r.text else None

    def select(self, table, **params):
        return self._r("GET", table, params=params) or []

    def insert(self, table, rows, on_conflict=None, merge=False, returning=True):
        params = {"on_conflict": on_conflict} if on_conflict else None
        prefer = []
        if on_conflict:
            prefer.append("resolution=merge-duplicates" if merge else "resolution=ignore-duplicates")
        prefer.append("return=representation" if returning else "return=minimal")
        return self._r("POST", table, params=params, json=rows, prefer=",".join(prefer)) or []

    def update(self, table, values, **filters):
        return self._r("PATCH", table, params=filters, json=values, prefer="return=representation") or []
