# Twiggy retrieval

Genie checks exact matches via MCP, uses hybrid retrieval for unresolved phrases and reranks eligible offers. The BGE worker runs independently of hosted chat inference. A hosted model may write a constrained opening about the shortlist. The backend supplies the verified menu facts and all transaction messages.

## Setup

Use Node 24 and the seeded PostgreSQL database from the [platform guide](../README.md). The verified local Python runtime is 3.14. Use an isolated environment on a fresh machine. A first model download requires network access. Skip the download flag when the pinned snapshot is cached.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install torch==2.12.0 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r rag/requirements.txt
$env:RAG_DOWNLOAD = '1'
npm.cmd run rag:index
Remove-Item Env:RAG_DOWNLOAD
npm.cmd start
```

Set `RAG_PYTHON` if the server needs an explicit interpreter path. `RAG_ENABLED=false` disables the worker. The health endpoint reports `warming`, `ready`, or `literal`. If a worker fails, exact search continues. A later retrieval can restart it after a 30-second delay. The process holds at most 16 in-flight lookups. A 3.5-second query timeout terminates a stalled worker. Startup has a separate 90-second timeout.

## Index and ranking

1. `scripts/rag-export.ts` reads one consistent catalog snapshot. The v2 index retains untrusted merchant descriptions as metadata only. It excludes user addresses, accounts, orders and chat history.
2. `chunks.py` joins each dish with its restaurant by ID. Each chunk preserves one offer and its filter fields. The 3,000 original IDs remain distinct. No sliding windows split an item or mix adjacent dishes. Only reviewed dish names, glosses, and cuisines enter the embedding text. Unknown names or suffixes stop the build. Glosses supply synonyms and food styles. They cannot establish ingredients, prices, or dietary suitability.
3. `index.py` embeds 46 distinct enriched descriptions and 46 base names with a pinned BGE small English model. Each 384-dimensional float32 vector has unit length. Identical text shares a vector. The index includes the offer mapping, content fingerprint and model revision. Build to a temporary file, validate the matrices, then replace the previous index atomically. Rebuild after catalog changes and restart the worker. Changed metadata requires no new vectors when texts stay the same.
4. `retrieve.py` compares the query with all 46 food concepts by dot product. A full scan at this size keeps the result exact without another database. The lexical index uses BM25-style term saturation, coverage, and unambiguous one-edit spelling corrections. The hybrid score combines lexical, enriched cosine and name cosine at weights 0.44, 0.41 and 0.15. A literal match adds 0.5 and restricts the candidate set. Otherwise require lexical evidence of 0.48 or at least 0.06 with enriched cosine of 0.56. These are heuristics, not probabilities. Only show candidates within 0.055 of the best eligible score. This favors precision and can miss paraphrases with no shared words.
5. The worker prefilters city, open flag, diet, allergens, spice, price and preparation allowance. Node subtracts per-restaurant travel time from the ETA cap before invoking the worker. Genie verifies candidate IDs against fresh MCP results. The reranker accepts a closed set of eligible IDs and Node validates the returned permutation. An outdated index can miss new offers. It cannot grant permission to place an order.

## Tests

Run from the repository root after building the index. Live checks use new demo identities on `BASE_URL` and require a ready worker.

```powershell
npm.cmd run rag:test
npm.cmd run rag:benchmark
npm.cmd run rag:live
npm.cmd run rag:benchmark -- --holdout
npm.cmd run rag:live -- --holdout
npm.cmd test
```

The [experiment plan](experiment.md) describes the five comparisons. The live check sends requests to Genie, verifies every suggested dish through an independent HTTP read, and inspects cart and orders for side effects. The development suite informed two glossary improvements and a tighter alternative cutoff. The holdout was authored separately after those changes. Do not use the development score as a general accuracy estimate.

## Results and limits

The [first live development run](../evidence/rag-live-initial.json) passed 38 of 38 cases but included 24 suggestions outside the labels. Two glossary edits and a score gap limit reduced this to zero on that set. The separate [first live holdout](../evidence/rag-live-holdout-initial.json) then passed 11 of 16 cases. Four unavailable combinations produced partial substitutions. One indirect meat query missed the intended dish.

The next revision required the same candidate to cover recognized name terms, restricted guesses for short phrases, added vowel-spelling tolerance and clarified the mutton search gloss. The following results are regression checks on known cases. There is no independent accuracy estimate for that revision.

| Method         | Development hits at 3 out of 30 | Development false matches out of 8 negatives | Follow-up hits at 3 out of 12 | Follow-up false matches out of 4 negatives |
| -------------- | ------------------------------- | -------------------------------------------- | ----------------------------- | ------------------------------------------ |
| Literal        | 12                              | 0                                            | 0                             | 0                                          |
| Lexical        | 29                              | 1                                            | 10                            | 2                                          |
| Dense names    | 23                              | 8                                            | 4                             | 4                                          |
| Dense enriched | 30                              | 8                                            | 10                            | 4                                          |
| Hybrid         | 30                              | 0                                            | 12                            | 0                                          |

See [development scores](../evidence/rag.json) and [follow-up scores](../evidence/rag-holdout.json). The updated HTTP checks passed [38 of 38](../evidence/rag-live.json) and [16 of 16](../evidence/rag-live-holdout.json). The positive criterion requires at least one relevant offer. One secondary suggestion was outside the labels. A potato fritter in a bread roll returned Vada Pav first and Chicken Kathi Roll second. Profile restrictions still apply. These small synthetic suites do not cover all food vocabulary. Catalog glosses and number of matching concepts affect the scores.

## Online deployment

The [Dockerfile](../Dockerfile) installs CPU dependencies and builds the v2 index from the v1 seed. Production workers load offline over private stdin and stdout. Each Node replica loads a separate encoder. Budget memory per replica and use worker readiness for smoke checks. A customized catalog requires rebuilding against its own export. The deployed image uses [int8 BGE](compact.py) with pinned model and tokenizer hashes. The [Render run](../evidence/render-live.json) verified retrieval and reranking. Sustained throughput remains unmeasured.
