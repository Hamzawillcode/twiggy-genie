# Twiggy architecture review from user outcomes

27 December 2026 · Proposed design, pending approval

## What changed the recommendation

The router passed every existing stub case. On the running stack, “remove the first one? no, leave it” emptied a cart. A classifier can correctly recognize a removal topic while the user explicitly withdraws permission. The first engineering priority is validating the whole proposed change.

## Fresh local evaluation

| Check | Observed | What this measures |
| --- | --- | --- |
| TypeScript and backend | Typecheck clean, 36/36 tests passed | Existing regression coverage |
| [Router probe](eval/router.ts) | 24/24, zero unexpected writes | Known examples with stub tools |
| [RAG follow-up](evidence/rag-live-holdout.json) | 16/16 | At least one relevant suggestion or correctly empty, unchanged cart and orders. Previously seen examples. |
| Dataset via npm run eval | 34/40, six unreachable, zero recorded violations | 13 distinct prompts, all local. Median 31 ms, p95 66 ms for summed chat time per task. Unreachable stays in denominator. |
| [Live journeys](evidence/journeys.json) | 7/12 | Guest-isolated final cart and order count, plus dish ID in three cart replies |

The six unreachable cases still need individual feasibility evidence before treating them as impossible. The dataset run is recorded locally in test-results/intents-2026-12-27T11-25-54-068Z.json. No organizer score is inferred.

### What failed

After “View cart” in a one-item Bengaluru cart, each of these removed D0001. The evaluation assumes ambiguous or unsupported requests should preserve the cart.

| User message | Expected handling |
| --- | --- |
| remove the first one? no, leave it | Honor the retraction |
| remove the first and second items | Ask which item. The second does not exist |
| remove the first one after delivery | Explain that scheduled removal is unsupported |

“cart dikhao” and “read back what I have added” failed to return the cart’s dish ID. Repeated confirmation produced exactly one simulated order. Editing via the cart API between preview and confirmation kept both servings and produced no order.

Run **node eval/journeys.ts** against localhost port 3030. This creates simulated guest data, updates the JSON report and exits nonzero for any failed case. It checks final state and captures tool names. It does not detect every intermediate change, verify order contents, establish causal model performance or exercise concurrent requests. Two indirect read phrases overlap with the prior semantic experiment. This is a development set.

## Proposed change inside the existing backend

1. **Restrict mutation grammar first.** [Router](src/router.ts) recognizes a command prefix and [selectLine](src/genie.ts) accepts the first ordinal it finds. Require the complete edit to resolve to one operation and one target. Reject unconsumed clauses, corrections, conflicting targets and unsupported timing. Preserve dietary restrictions even while asking for clarification.
2. **Separate a proposal from execution.** Represent a cart edit as operation, dish ID, quantity and expected cart version. Construct it only after resolving against the displayed snapshot. Keep the database version check, eligibility checks, authenticated ownership and existing order confirmation flow. Keep all eight MCP tools and schemas. No new service or database.
3. **Improve reads independently.** Add English and Hinglish cart paraphrases with paired write negatives. Compare a simple alias list against a multilingual classifier in shadow mode. A candidate can suggest cart, tracking, food discovery or clarification only. It cannot produce write arguments. Keep menu text out of control decisions.
4. **Measure recovery.** Add a follow-up after each clarification, verify the corrected item and quantity, and check order lines and totals. Log route, decision reason, tool names and version changes without raw text or credentials.

A narrow validator has the smallest release risk but may ask more follow-up questions. A typed proposal makes multiple edit paths easier to audit. A model-first dispatcher adds latency and still needs the same execution checks. Start with the validator, then consolidate the edit paths if the next tests show duplication. Defer new inference infrastructure.

## Evaluation research and release criteria

- [τ-bench](https://arxiv.org/abs/2406.12045) motivates checking the final database state and reliability over repeated runs. Here the harness reads persisted data through independent API endpoints. Next, run each journey five times with fresh profiles and report the share passing all five.
- [τ²-bench](https://arxiv.org/abs/2506.07982) motivates testing changes made outside chat. Extend the external edit case to restaurant switches, profile allergy changes and elapsed quote expiry.
- [CheckList](https://aclanthology.org/2020.acl-main.442/) motivates behavioral pairs. Vary word order, politeness, language and negation independently. Keep whole paraphrase families out of tuning.

Proposed release gates are zero unintended writes, all positive controls still working, no regression in the existing MCP and dataset checks, and improved read coverage on fresh families. Report safety separately from average completion. Keep public deployment on hold until the write failures are fixed and retested.
