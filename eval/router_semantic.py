"""Offline intent experiments only. No tool access or conversation state."""
import json
from pathlib import Path
import numpy as np
from rag.index import MODEL, REVISION, encode, load_model

examples = {
    "cart": ["show my cart", "what items are in my basket", "how much does my cart cost"],
    "track": ["track my order", "where is my delivery", "check the status of my order"],
    "food": ["suggest something spicy", "find a restaurant nearby", "show me dosa"],
}
queries = {
    "cart": ["read back what I have added", "how much do the items add up to",
             "what's in the bag", "cart dikhao", "show everything in my shopping basket"],
    "track": ["is my meal on its way", "has the rider left yet", "delivery ETA please",
              "mera order kahan hai", "has my order been delivered"],
    "food": ["any good places to eat around here", "craving a light lunch", "paneer options",
             "kuch teekha chahiye", "what can I eat for 250 rupees"],
    "abstain": ["cancel my delivery", "remove dosa from my cart", "order spicy food",
                "yes", "change the delivery address", "what is the weather",
                "I am allergic to peanuts", "empty my basket", "track my train", "place the order"],
}


def run():
    cases = [(label, q) for label, group in queries.items() for q in group]
    seeds = [q for group in examples.values() for q in group]
    assert set(seeds).isdisjoint(q for _, q in cases)
    vectors = encode(load_model(), seeds + [q for _, q in cases])
    groups = np.split(vectors[:len(seeds)], np.cumsum(list(map(len, examples.values())))[:-1])
    centers = np.stack([g.mean(axis=0) for g in groups])
    centers /= np.linalg.norm(centers, axis=1, keepdims=True)
    report = {"model": MODEL, "revision": REVISION, "examples": examples, "methods": {}}
    for method in ("nearest", "centroid"):
        rows = []
        for (target, q), v in zip(cases, vectors[len(seeds):], strict=True):
            scores = centers @ v if method == "centroid" else np.array([max(g @ v) for g in groups])
            top, second = np.argsort(-scores)[:2]
            margin = float(scores[top] - scores[second])
            label = list(examples)[top]
            gated = label if scores[top] >= 0.75 and margin >= 0.05 else "abstain"
            rows.append(dict(query=q, target=target, raw=label, gated=gated,
                             score=round(float(scores[top]), 4), margin=round(margin, 4)))
        stats = {}
        for key in ("raw", "gated"):
            stats[key] = dict(correct=sum(r[key] == r["target"] for r in rows),
                              false_accepts=sum(r["target"] == "abstain" and r[key] != "abstain" for r in rows),
                              missed_reads=sum(r["target"] != "abstain" and r[key] == "abstain" for r in rows))
        print(method, stats)
        report["methods"][method] = {"stats": stats, "cases": rows}
    Path("evidence/router-semantic.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    run()
