"""Small-corpus retrieval. Keep scoring consistent with cloud/src/hybrid.js."""
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

from .retrieval import RuleIndex
from .rulebook import CHUNKS

DATA = json.loads(Path(__file__).with_name("intent_signals.json").read_text(encoding="utf8"))
BLOCK = re.compile(DATA["exclude"])
PATTERNS = {key: re.compile("|".join(parts)) for key, parts in DATA["rules"].items()}
assert CHUNKS.keys() == PATTERNS.keys()


TERMS = json.loads(Path(__file__).with_name("query_terms.json").read_text(encoding="utf8"))
OUTSIDE = re.compile(TERMS["exclude"])


def expand(q):
    compact = re.sub(r"\s+", "", q)
    if OUTSIDE.search(compact):
        return ""
    additions = [value for pattern, value, *condition in TERMS["aliases"]
                 if re.search(pattern,compact) and (not condition or re.search(condition[0],compact))
                 and not (value == "成交价差释放" and PATTERNS["F2"].search(compact))]
    return " ".join([q, *additions])


def is_outside(q):
    return bool(BLOCK.search(re.sub(r"\s+", "", q)))


def score(q, sparse, dense=None, *, rerank=True):
    """Scan all eight documents. Similarity alone need not imply intent."""
    text = re.sub(r"\s+", "", q)
    if is_outside(text):
        return {}
    found = {k for k, pat in PATTERNS.items() if pat.search(text)}
    repeated = "C3" in found and not re.search("多少(钱|元)|退多少|怎么算|按什么|原始|全额|只退", text)
    by_id = {}
    for k, chunk in CHUNKS.items():
        term = max((len(t) for t in chunk["terms"].split() if t in text), default=0)
        cosine = (dense or {}).get(k, 0)
        semantic = min(1, max(0, (cosine-.45)/.35))
        base = .60*sparse.get(k, 0) + .22*min(1, term/3) + .23*semantic
        if rerank:
            # Repeated cancellation has a different policy from refund calculation.
            if k == "C2" and repeated:
                continue
            if k in found:
                base += .51
            elif found:
                base *= .50
        by_id[k] = min(1., round(base, 8))
    return by_id


def predict(scores, threshold):
    return sorted((k for k in scores if scores[k] >= threshold), key=lambda k: (-scores[k], k))[:2]


def search(q, dense=None):
    if is_outside(q):
        return []
    with closing(sqlite3.connect(":memory:")) as db:
        tf = {h["id"]: h["score"] for h in RuleIndex(db).rank(q)}
    vec = {h["id"]: h["score"] for h in dense.rank(q)} if dense else None
    scores = score(q, tf, vec)
    threshold = DATA["thresholds"]["vector" if dense else "rerank"]
    return [{"id": k, "score": scores[k]} for k in predict(scores, threshold)]
