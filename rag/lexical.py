"""Keyword ranking for unique dish names and curated catalog text."""
from collections import Counter, defaultdict
from math import log1p
import re
from unicodedata import normalize


_FILLER = frozenset("a an and the of in on with for from to is are me i some please".split())


def _tokens(value: str) -> tuple[str, ...]:
    folded = normalize("NFKD", value.casefold()).encode("ascii", "ignore").decode()
    return tuple(t for t in re.findall(r"[a-z0-9]+", folded) if t not in _FILLER)


def _one_edit(a: str, b: str) -> bool:
    """An insertion, deletion, substitution or adjacent transposition."""
    if len(a) > len(b):
        a, b = b, a
    if len(b) - len(a) > 1:
        return False
    i = 0
    while i < len(a) and a[i] == b[i]:
        i += 1
    if len(b) > len(a):
        return a[i:] == b[i + 1:]
    return a[i + 1:] == b[i + 1:] or (
        a[i:i + 2] == b[i:i + 2][::-1] and a[i + 2:] == b[i + 2:]
    )


class LexicalIndex:
    """One posting per term and dish, with BM25 saturation computed at build time."""

    def __init__(self, docs: list[dict]):
        self.names = [_tokens(d["base"]) for d in docs]
        self.postings = defaultdict(list)
        frequencies = []
        for doc, name in zip(docs, self.names):
            counts = Counter(_tokens(doc["text"]))
            counts.update(_tokens(doc["cuisine"]))
            for term in name:
                counts[term] += 3
            frequencies.append(counts)
        mean = sum(f.total() for f in frequencies) / max(1, len(docs)) or 1
        for i, counts in enumerate(frequencies):
            k = 1.2 * (0.25 + 0.75 * counts.total() / mean)
            for term, tf in counts.items():
                self.postings[term].append((i, tf / (tf + k)))
        self.idf = {
            term: log1p((len(docs) - len(rows) + 0.5) / (len(rows) + 0.5))
            for term, rows in self.postings.items()
        }
        self.name_vocab = sorted({term for name in self.names for term in name})

    def corrected(self, words):
        corrected = {}
        for word in sorted(set(words)):
            if word in self.postings or not word.isalpha() or len(word) < 4:
                continue
            candidates = [t for t in self.name_vocab if len(t) >= 4 and _one_edit(word, t)]
            if len(candidates) == 1:
                corrected[word] = candidates[0]
        return tuple(corrected.get(t, t) for t in words)

    def compatible(self, query, doc):
        terms = set(self.corrected(_tokens(query)))
        available = set(_tokens(doc["text"]+" "+doc["base"]))
        if "bun" in available:
            available.update(("bread", "roll"))
        required = terms.intersection(self.name_vocab)
        if not required.issubset(available):
            return False
        if len(terms) <= 2 and required:
            for missing in terms - available:
                skeleton = re.sub("[aeiou]+", "", missing)
                if len(skeleton)<3 or not any(re.sub("[aeiou]+", "", word)==skeleton
                                               for word in _tokens(doc["base"])):
                    return False
        return True

    def scores(self, query: str) -> list[float]:
        words = _tokens(query)
        terms = set(words)
        scores = [0.0] * len(self.names)
        if not terms:
            return scores
        normalized = self.corrected(words)
        coverage = [0] * len(scores)
        weight_sum = 0.0
        for term in sorted(set(normalized)):
            weight = self.idf.get(term, 0.0)
            weight_sum += weight
            for i, saturation in self.postings.get(term, ()):
                scores[i] += weight * saturation
                coverage[i] += 1
        if not weight_sum:
            return scores
        for i, name in enumerate(self.names):
            if name == words:
                scores[i] = 1.0
            elif name == normalized:
                scores[i] = 0.91
            else:
                fraction = coverage[i] / len(terms)
                scores[i] = fraction * (0.25 + 0.75 * scores[i] / weight_sum)
        return scores
