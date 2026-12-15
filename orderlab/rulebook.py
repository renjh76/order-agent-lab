"""One versioned source for the topic lookup and the offline retrieval index."""
from hashlib import sha256
import json
from pathlib import Path

SOURCE = Path(__file__).with_name("rulebook.json")


def load_book(path=SOURCE):
    raw = path.read_bytes().replace(b"\r\n",b"\n")
    rules, chunks = {}, {}
    for entry in json.loads(raw):
        topic, rid = entry["topic"], entry["rule_id"]
        if (topic in rules or not entry["chunks"] or not rid
                or any(r["rule_id"]==rid for r in rules.values())):
            raise ValueError("Duplicate or empty rule")
        for item in entry["chunks"]:
            if (item["id"] in chunks or not all(item[k].strip() for k in ("id","title","text","terms"))
                    or {"topic","rule_id"} & item.keys()):
                raise ValueError("Invalid rule chunk")
            chunks[item["id"]] = dict(item,topic=topic,rule_id=rid)
        # Preserve the full topic wording, but index the duplicated price rule only under F2.
        full = "".join(c.get("prefix", "") + c["text"] for c in entry["chunks"])
        rules[topic] = {"rule_id": rid, "text": full}
    if set(rules)!={"cancel","fill","conservation"}:
        raise ValueError("Rule topics must match the assistant tool schema")
    return rules, chunks, sha256(raw).hexdigest()


RULES, CHUNKS, SOURCE_HASH = load_book()
