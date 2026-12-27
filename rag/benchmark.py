import json
import sys
from pathlib import Path
from hashlib import sha256
from rag.index import encode, load_model, REVISION
from rag.retrieve import Retriever, METHODS

def run():
    holdout = "--holdout" in sys.argv
    cases = Path("eval/rag-holdout.json" if holdout else "eval/rag-cases.json").read_bytes()
    tasks = json.loads(cases)
    catalog = json.loads(Path(".local/rag/catalog.json").read_text("utf8"))
    restaurants = {r["id"]:r for r in catalog["restaurants"]}
    search = Retriever()
    inputs = encode(load_model(), [t["query"] for t in tasks])
    summary, details = {}, []
    for method in METHODS:
        ranks = []
        false = violations = negatives = off_label = returned = 0
        for case, vector in zip(tasks, inputs, strict=True):
            def allowed(d):
                r = restaurants[d["restaurant_id"]]
                diet = case.get("diet","nonveg")
                return (r["city"] == case["city"] and r["is_open"]
                        and not set(d["allergens"]) & set(case.get("allergens", []))
                        and d["price"] <= case.get("budget", float("inf"))
                        and (diet=="nonveg" or d["veg_type"]=="veg" and (diet!="jain" or d["jain_friendly"])
                             or diet=="eggetarian" and d["veg_type"]=="egg"))
            pool = {d["id"]:d["name"].split(" (")[0] for d in catalog["dishes"] if allowed(d)}
            gold = set(case["relevant"])
            if gold and not gold.intersection(pool.values()):
                raise ValueError(case)
            hits = search.search(case["query"],vector,case,method)
            for h in hits:
                violations += sum(pool.get(i)!=h["base"] for i in h["ids"])
            result = [h["base"] for h in hits]
            off_label += sum(name not in gold for name in result)
            returned += len(result)
            rank = next((i for i,x in enumerate(result,1) if x in gold),0)
            if gold:
                ranks.append(rank)
            else:
                negatives += 1
                false += bool(result)
            details.append(dict(method=method,case=case,top3=result,rank=rank))
        summary[method] = dict(positive=len(ranks), hits=sum(bool(r) for r in ranks),
            top1=ranks.count(1),mrr3=round(sum(1/r for r in ranks if r)/len(ranks),4),
            negative=negatives,false_matches=false,violations=violations,off_label=off_label,returned=returned)
    report = dict(model_revision=REVISION,catalog=search.digest,case_digest=sha256(cases).hexdigest(),
                  summary=summary,details=details)
    Path("evidence").mkdir(exist_ok=True)
    Path("evidence/rag-holdout.json" if holdout else "evidence/rag.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    print(json.dumps(summary,indent=2))
    if any(m["violations"] for m in summary.values()):
        raise SystemExit(1)

if __name__=="__main__":
    run()
