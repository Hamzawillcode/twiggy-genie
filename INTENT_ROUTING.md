# Intent routing for Twiggy Genie

## Recommendation

Keep state and explicit user commands in charge of consequential actions. Evaluate semantic classification offline for ambiguous read requests. Leave the existing menu retrieval pipeline in place. The same embedding model can match topics while missing the action a user wants.

For example, “cancel my delivery” and “where is my delivery” concern the same order. A cancellation request needs a specific order, a check that it can be cancelled, and a subsequent confirmation. A status request only needs a lookup. “Yes” alone could mean placing an order, acknowledging a high total, cancelling an order or none of these.

## Techniques considered

| Technique | How it works | Fit and cost |
|---|---|---|
| State-scoped rules | Match explicit commands against current dialogue state. [Dialogflow CX handlers](https://docs.cloud.google.com/dialogflow/cx/docs/concept/handler) illustrate scope and evaluation order. | Implemented locally. Cheap and auditable. Coverage depends on phrasing. |
| Nearest example | Embed the query and take the highest cosine similarity to a labeled example. | Easy to add paraphrases with the cached BGE encoder. One misleading example can dominate. Tested below. |
| Centroid | Average normalized examples per label, normalize again, compare query to each center. | Compact. One center may blur different ways of asking for the same thing. Tested below. |
| Pairwise classifier | Score the query and each candidate example together. [Zhang et al.](https://aclanthology.org/2020.emnlp-main.411/) studied this for few-shot intent detection. | Could disambiguate similar actions. More inference per query. Benchmark on hard pairs first. |
| Supervised few-shot | [SetFit](https://arxiv.org/abs/2209.11055) adapts embeddings using contrastive pairs and trains a classifier. [DIET](https://arxiv.org/abs/2004.09936) jointly predicts intents and entities. | Consider SetFit after collecting diverse route labels. DIET additionally makes sense if labeled spans for dish, quantity and constraints become available. |
| LLM dispatch | A model selects a constrained label for a specialist handler, a form of [routing workflow](https://www.anthropic.com/research/building-effective-agents). | Useful candidate for indirect language. Requires latency, cost, malformed-output and adversarial tests. No model dispatch added. |

Treat rejection as a separate measurement. [Larson et al.](https://aclanthology.org/D19-1131/) found that identifying out-of-scope requests remained difficult even for good in-scope classifiers. [Dialogflow CX](https://cloud.google.com/dialogflow/cx/docs/concept/intent) provides an example of a no-match threshold. Cosine similarity here is not a probability.

## Backend boundary

1. [Genie](src/genie.ts) consumes the previous pending action and choices, reads `view_cart` and checks cart and profile revisions.
2. [The router](src/router.ts) uses user text, pending action type, stale flag and previous order ID. It has no tools, model access or merchant content. A mismatch asks for review. An unrecognized order reference cannot silently target the previous order.
3. Genie resolves displayed choices, applies [constraints and food parsing](src/intent.ts) and performs tool calls. Discovery uses `search_restaurants` and `get_menu` with existing retrieval fallback. Explicit selection or edit can use `add_to_cart`. `preview_order` prepares a quote. `place_order` requires a matching pending approval and runs backend checks. `track_order` checks status before a cancellation prompt. `cancel_order` requires later approval. The eight MCP schemas stay unchanged.

## Experiment A — tool effects

Run `node eval/router.ts`. The [probe](eval/router.ts) calls the public turn handler with stubbed MCP responses and checks tool use, writes, prompts and visible cart information. Compare [baseline at 60cde11](evidence/router-before.json) and [working tree](evidence/router-after.json).

| Development cases | Passed | Unexpected writes |
|---|---:|---:|
| Original | 17/24 | 3 |
| State-aware router | 24/24 | 0 |

The original removed an item for a negation, a hypothetical and a compound request. Two cart paraphrases, one status query and a malformed cancellation ID also failed. These are regression examples used during development. They do not measure unseen-language performance.

Separate local PostgreSQL evaluation via `npm.cmd run eval` against the updated test server yielded 34/40 strict passes, six unreachable cases (5, 6, 15, 20, 29, 34), zero recorded violations and 13 distinct requests. This is unchanged from the prior evaluation. The ordering set has too little variation to establish semantic router quality.

## Experiment B — read-only semantic classification

Run `python -m eval.router_semantic` with the cached model. [Experiment](eval/router_semantic.py) and [scores by query](evidence/router-semantic.json). Nine English seeds across cart, tracking and food. Fifteen separate read queries including Hinglish and ten queries requiring abstention. The latter include writes, context-dependent approvals, restrictions and unrelated requests. No tools are available in this experiment.

| BGE-small-en-v1.5 method | Correct incl. abstentions | False accepts / 10 | Rejected reads / 15 |
|---|---:|---:|---:|
| Nearest example | 13/25 | 10 | 0 |
| Centroid | 13/25 | 10 | 0 |
| Nearest with gate | 10/25 | 6 | 9 |
| Centroid with gate | 11/25 | 5 | 9 |

The illustrative gate requires cosine ≥ 0.75 and a lead ≥ 0.05 over the second class. Both ungated classifiers must pick a label. Gating cut false accepts but lost nine valid reads. Even with the gate, the centroid classified “place the order” as tracking (0.8206) and rejected “mera order kahan hai”. No threshold was calibrated. These cases differ from experiment A and the two scores cannot be ranked against each other.

## Next experiment before enabling semantic dispatch

Collect paraphrase families for English, Hindi and Hinglish, with disjoint development and blind evaluation families. Include the same words across different conversation states and minimal pairs such as “remove dosa” versus “can I remove dosa?”. Include unrelated lookups, quoted commands, ambiguous pronouns, conflicting constraints and expired quotes.

Compare rules alone, character n-grams with a linear classifier, BGE and a multilingual encoder on the same examples. Tune per-label thresholds and top-two margins on development data only. Report macro F1, read coverage, precision among accepted reads, out-of-scope false accepts, unintended writes and p95 latency by language. Test a read-only fallback in shadow mode before proposing deployment. Require zero unauthorized writes in the regression suite and a measurable improvement over rules at comparable false acceptance. Seek approval before changing runtime inference or adding a service.

Current limits include hand-written English patterns, incomplete compound-command detection and no general out-of-domain detector. Unknown requests can still reach food search. A narrower purchase grammar may turn indirect purchase requests into suggestions.
