# Retrieval comparison

Freeze the relevance labels independently of ranking. Use the same city, availability, diet, allergen and budget constraints for every method. Collapse menu variants by base name after filtering. Compare literal name and cuisine substring, lexical retrieval, dense BGE on names, dense BGE on enriched chunks and hybrid scoring on the same catalog. The substring control models the dish filter and excludes merchant-name lookup.

Count a hit when one labeled food appears in the top three. Report reciprocal rank at three for positive queries and false matches for negative queries. Reject an invalid positive fixture instead of quietly excluding it. Require zero policy violations and no additional false matches versus literal lookup before recommending a default. Require better positive hit rate than literal lookup. Prefer the simpler method when it ties or beats the hybrid on both hit rate and reciprocal rank with equal negative performance.

These labels measure retrieval, separately from ordering success. The retrieval methods use deterministic inference. Rebuild identical inputs and verify index reuse and stable rankings. Keep the original run if follow-up experiments change the ranking rules.
