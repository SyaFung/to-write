# -*- coding: utf-8 -*-
"""In-memory search index: CJK bigrams + Latin prefixes."""
from __future__ import annotations

import re
import threading

from .schema import entity_title, iter_leaf_fields

CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+")
WORD_RE = re.compile(r"[a-zA-Z0-9_]+")


def _cjk_tokens(text: str) -> list[str]:
    out = []
    for run in CJK_RE.findall(text):
        if len(run) == 1:
            out.append(run)
        else:
            out.extend(run[i:i + 2] for i in range(len(run) - 1))
    return out


def _latin_tokens(text: str) -> list[str]:
    out = []
    for w in WORD_RE.findall(text.lower()):
        if len(w) > 32:
            w = w[:32]
        out.extend(w[:i] for i in range(1, len(w) + 1))
    return out


def tokens_for(text: str) -> set[str]:
    return set(_cjk_tokens(text)) | set(_latin_tokens(text))


def query_tokens(text: str) -> list[str]:
    text = (text or "").strip().lower()
    if not text:
        return []
    out = []
    for run in CJK_RE.findall(text):
        if len(run) == 1:
            out.append(run)
        else:
            out.extend(run[i:i + 2] for i in range(len(run) - 1))
    out.extend(WORD_RE.findall(text))
    # unique, keep order
    seen, res = set(), []
    for t in out:
        if t not in seen:
            seen.add(t)
            res.append(t)
    return res


def flatten_text(value, skip_keys=("assetId", "entryId", "focal", "novelId")) -> list[str]:
    out = []
    if value is None:
        return out
    if isinstance(value, str):
        if value.strip():
            out.append(value)
    elif isinstance(value, bool):
        pass
    elif isinstance(value, (int, float)):
        out.append(str(value))
    elif isinstance(value, list):
        for item in value:
            out.extend(flatten_text(item, skip_keys))
    elif isinstance(value, dict):
        # media object: caption / name are useful, assetId is noise
        for k, v in value.items():
            if k in skip_keys:
                continue
            if k == "label" and isinstance(v, str):
                out.append(v)
            else:
                out.extend(flatten_text(v, skip_keys))
    return out


class SearchIndex:
    def __init__(self):
        self.lock = threading.RLock()
        self.docs: dict[str, dict] = {}
        self.postings: dict[str, set[str]] = {}

    @staticmethod
    def _key(tab_id: str, entry_id: str) -> str:
        return f"{tab_id}\x1f{entry_id}"

    def rebuild(self, ws) -> None:
        with self.lock:
            self.docs.clear()
            self.postings.clear()
            for tab in ws.list_tabs():
                if tab.get("kind") == "extension":
                    continue
                for entry in ws.list_entries(tab["id"], use_index=False):
                    self._index(tab, entry)

    def index_entry(self, tab: dict, entry: dict) -> None:
        with self.lock:
            self._remove(tab["id"], entry["id"])
            if tab.get("kind") == "extension":
                return
            self._index(tab, entry)

    def _index(self, tab: dict, entry: dict) -> None:
        title = entity_title(tab, entry)
        parts = [title]
        vals = entry.get("values") or {}
        for f in iter_leaf_fields(tab.get("fields", [])):
            if f["type"] in ("section", "note", "formula", "box"):
                continue
            parts.extend(flatten_text(vals.get(f["id"])))
        haystack = " ".join(parts)
        key = self._key(tab["id"], entry["id"])
        toks = tokens_for(haystack)
        self.docs[key] = {
            "key": key, "tabId": tab["id"], "entryId": entry["id"],
            "title": title, "haystack": haystack, "haystack_l": haystack.lower(),
            "title_l": title.lower(), "updatedAt": entry.get("updatedAt", ""),
        }
        for t in toks:
            self.postings.setdefault(t, set()).add(key)

    def remove_entry(self, tab_id: str, entry_id: str) -> None:
        with self.lock:
            self._remove(tab_id, entry_id)

    def _remove(self, tab_id: str, entry_id: str) -> None:
        key = self._key(tab_id, entry_id)
        doc = self.docs.pop(key, None)
        if not doc:
            return
        for t in tokens_for(doc["haystack"]):
            bucket = self.postings.get(t)
            if bucket:
                bucket.discard(key)
                if not bucket:
                    self.postings.pop(t, None)

    def remove_tab(self, tab_id: str) -> None:
        with self.lock:
            for key in [k for k, d in self.docs.items() if d["tabId"] == tab_id]:
                self._remove(tab_id, self.docs[key]["entryId"])

    def search(self, q: str, tabs: list[dict], tab_id: str | None = None, limit: int = 40) -> list[dict]:
        q = (q or "").strip()
        if not q:
            return []
        toks = query_tokens(q)
        if not toks:
            return []
        ql = q.lower()
        with self.lock:
            sets = []
            for t in toks:
                bucket = self.postings.get(t)
                if not bucket:
                    return []
                sets.append(bucket)
            sets.sort(key=len)
            keys = set(sets[0])
            for s in sets[1:]:
                keys &= s
                if not keys:
                    return []
            results = []
            tab_map = {t["id"]: t for t in tabs}
            for key in keys:
                doc = self.docs.get(key)
                if not doc:
                    continue
                if tab_id and doc["tabId"] != tab_id:
                    continue
                tab = tab_map.get(doc["tabId"])
                if not tab:
                    continue
                hay = doc["haystack_l"]
                score = hay.count(ql) * 2
                if ql in doc["title_l"]:
                    score += 6
                elif all(t in doc["title_l"] for t in toks):
                    score += 3
                idx = hay.find(ql)
                if idx < 0:
                    snippet = doc["haystack"][:80]
                else:
                    start = max(0, idx - 28)
                    snippet = ("…" if start > 0 else "") + doc["haystack"][start:idx + len(q) + 42]
                results.append({
                    "tabId": doc["tabId"], "tabName": tab.get("name", ""),
                    "entryId": doc["entryId"], "title": doc["title"],
                    "snippet": snippet, "updatedAt": doc["updatedAt"], "score": score,
                })
        results.sort(key=lambda r: (-r["score"], r["updatedAt"]), reverse=False)
        return results[:limit]
