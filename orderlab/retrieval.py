"""Small offline Chinese TF-IDF retriever. SQLite stores the sparse postings."""
from collections import Counter
import json
import math
import re
import sqlite3

from .rulebook import CHUNKS, SOURCE_HASH

VERSION = "han12-v1:" + SOURCE_HASH


def tokens(text):
    for run in re.findall(r"[\u4e00-\u9fff]+", text):
        yield from run
        for pos in range(len(run) - 1):
            yield run[pos:pos+2]


def vector(counts, idf):
    weights = {term: (1 + math.log(n)) * idf.get(term, 1 + math.log(1 + len(CHUNKS)))
               * (0.22 if len(term) == 1 else 1) for term, n in counts.items()}
    norm = math.sqrt(sum(x*x for x in weights.values()))
    return {term: value/norm for term, value in weights.items()}


class RuleIndex:
    """The caller owns this dedicated index connection. No order/customer data is indexed."""

    def __init__(self, db: sqlite3.Connection):
        self.db = db
        with db:
            db.execute("CREATE TABLE IF NOT EXISTS rag_meta (version TEXT PRIMARY KEY)")
            db.execute("CREATE TABLE IF NOT EXISTS rag_idf (term TEXT PRIMARY KEY, idf REAL)")
            db.execute("""CREATE TABLE IF NOT EXISTS rag_postings
                          (term TEXT, doc TEXT, weight REAL, PRIMARY KEY(term, doc))""")
            if db.execute("SELECT version FROM rag_meta").fetchall() != [(VERSION,)]:
                self._build()
        self.idf = dict(db.execute("SELECT term,idf FROM rag_idf"))

    def _build(self):
        docs = {key: Counter(tokens(" ".join((item["title"], item["terms"], item["text"]))))
                for key, item in CHUNKS.items()}
        freq = Counter(term for doc in docs.values() for term in doc)
        idf = {term: 1 + math.log((1 + len(docs))/(1 + n)) for term, n in freq.items()}
        self.db.execute("DELETE FROM rag_postings")
        self.db.execute("DELETE FROM rag_idf")
        self.db.execute("DELETE FROM rag_meta")
        self.db.executemany("INSERT INTO rag_idf VALUES (?, ?)", idf.items())
        self.db.executemany("INSERT INTO rag_postings VALUES (?, ?, ?)",
                            ((term, key, weight) for key, counts in docs.items()
                             for term, weight in vector(counts, idf).items()))
        self.db.execute("INSERT INTO rag_meta VALUES (?)", (VERSION,))

    def rank(self, question, *, split=False):
        if not isinstance(question, str) or not 1 <= len(question.strip()) <= 300:
            raise ValueError("请输入 1 到 300 字的问题。")
        parts = re.split(r"[，,。；;？?！!\n]+", question) if split else [question]
        candidates = []
        for part in parts:
            if not part.strip():
                continue
            for pos, hit in enumerate(self._rank_one(part.strip()), 1):
                candidates.append(dict(hit, part=part.strip(), position=pos))
        # Reserve first choices across clauses before taking any second choices.
        return sorted(candidates, key=lambda h: (h["position"], -h["score"], h["id"]))

    def _rank_one(self, question):
        query = vector(Counter(tokens(question)), self.idf)
        rows = self.db.execute("""
            SELECT p.doc, SUM(p.weight * q.value), GROUP_CONCAT(p.term)
            FROM json_each(?) AS q JOIN rag_postings AS p ON p.term = q.key
            GROUP BY p.doc ORDER BY 2 DESC, p.doc
        """, (json.dumps(query),))
        return [{"id": key, "score": min(score, 1.0),
                 "matches": sorted(terms.split(","), key=lambda s: (-len(s), s))[:6]}
                for key, score, terms in rows]


def select(ranked, k=2, threshold=0.10, *, min_ratio=0.0):
    """Apply optional relative cutoffs within each clause, before deduplication."""
    if (type(k) is not int or not 1 <= k <= len(CHUNKS)
            or not 0 <= threshold <= 1 or not 0 <= min_ratio <= 1):
        raise ValueError("无效的条数、阈值或相对分数比例。")
    best = {}
    if min_ratio:
        for hit in ranked:
            part = hit["part"]
            best[part] = max(best.get(part, 0), hit["score"])
    unique = {}
    for hit in ranked:
        if hit["score"] >= threshold and (not min_ratio or hit["score"] >= min_ratio * best[hit["part"]]):
            unique.setdefault(hit["id"], hit)
            if len(unique) == k:
                break
    return list(unique.values())
