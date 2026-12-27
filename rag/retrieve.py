"""Rank semantic units once, then expand them back to eligible catalog IDs."""
from collections import defaultdict
import re

import numpy as np

from rag.index import load
from rag.lexical import LexicalIndex

METHODS = ("literal", "lexical", "names", "dense", "hybrid")


def eligible(row, profile):
    diet = profile.get("diet", "nonveg")
    allowed = {"veg": ("veg",), "jain": ("veg",), "eggetarian": ("veg", "egg"),
               "nonveg": ("veg", "egg", "nonveg")}
    return (row["city"] == profile["city"] and row["is_open"] is True
            and row["veg_type"] in allowed.get(diet, ())
            and (diet != "jain" or row["jain_friendly"] is True)
            and not set(profile.get("allergens", ())).intersection(row["allergens"])
            and profile.get("minSpice",0) <= row["spice_level"] <= profile.get("maxSpice",5)
            and ("maxPrep" not in profile or row["prep_minutes"] <= profile["maxPrep"].get(row["restaurant_id"], -1))
            and (profile.get("budget") is None or row["price"] <= profile["budget"]))


def normalize(text):
    return " ".join(re.findall("[a-z0-9]+", text.lower()))


class Retriever:
    def __init__(self, index=None):
        manifest, matrix = index or load()
        self.digest = manifest["catalog_digest"]
        self.locations = [dict(id=key, lat=r["lat"], lng=r["lng"]) for key,r in manifest["restaurants"].items()]
        self.groups = defaultdict(list)
        for c in manifest["chunks"]:
            self.groups[c["text"]].append(c)
        self.docs = [items[0] for items in self.groups.values()]
        self.doc_by_id = {row["id"]:i for i,group in enumerate(self.groups.values()) for row in group}
        self.lex = LexicalIndex(self.docs)
        positions = {s:i for i,s in enumerate(manifest["texts"])}
        self.names = np.stack([matrix[positions[c["base"]]] for c in self.docs])
        self.dense = np.stack([matrix[positions[c["text"]]] for c in self.docs])

    def rerank(self, query, vector, ids):
        """Stable ties preserve upstream price, ETA and taste ordering for equivalent dishes."""
        lexical = np.asarray(self.lex.scores(query))
        scores = .55 * (self.dense @ vector) + .2 * (self.names @ vector) + .25 * lexical
        return sorted(ids, key=lambda key: -scores[self.doc_by_id[key]])

    def rank(self, query, vector, method="hybrid"):
        if method not in METHODS:
            raise ValueError("Unknown ranking method")
        q = normalize(query)
        if not q:
            return []
        lexical = self.lex.scores(q)
        name_sim = self.names @ vector
        dense_sim = self.dense @ vector
        ranked = []
        direct = any(q in normalize(d["base"]) or q in normalize(d["cuisine"]) for d in self.docs)
        for i, doc in enumerate(self.docs):
            name = normalize(doc["base"])
            cuisine = normalize(doc["cuisine"])
            literal = q in name or q in cuisine
            lex = float(lexical[i])
            dense = float(dense_sim[i])
            plain = float(name_sim[i])
            if method == "literal":
                if not literal:
                    continue
                score = 1
            elif method == "lexical":
                if lex < .35:
                    continue
                score = lex
            elif method in ("names","dense"):
                score = plain if method == "names" else dense
                if score < .56:
                    continue
            else:
                if direct and not literal:
                    continue
                if not literal and lex < .48 and (dense < .56 or lex < .06):
                    continue
                if not literal and not self.lex.compatible(q, doc):
                    continue
                score = .44*lex + .41*dense + .15*plain + .5*literal
            ranked.append((score,i))
        return sorted(ranked, key=lambda item:(-item[0],self.docs[item[1]]["base"]))

    def search(self, query, vector, profile, method="hybrid", k=3):
        hits = []
        for score,i in self.rank(query,vector,method):
            if method == "hybrid" and hits and score < hits[0]["score"] - .055:
                break
            doc = self.docs[i]
            items = [row for row in self.groups[doc["text"]] if eligible(row, profile)]
            if not items:
                continue
            hits.append(dict(base=doc["base"],score=round(score,5),ids=[c["id"] for c in items]))
            if len(hits) == k:
                break
        return hits
