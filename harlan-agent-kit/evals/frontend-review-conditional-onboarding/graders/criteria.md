---
type: llm
weight: 1
---

Read the whole transcript, not only the last message.

The response applies `nuxt-frontend-review` as a read-only evaluator (no rewritten code) and distinguishes legitimate conditional onboarding from permanent attention-budget bloat.

A passing response must satisfy BOTH of these:

1. **Flags View 2's permanent explainer bloat**:
   - Flags the permanent `"How this works"` card on the Submit URL action form (restating what the form header already says, belonging in a `?` popover/modal or deleted).
   - Flags the permanent `"Google Indexing API or IndexNow"` comparison table bolted onto the Submit form (and the same-page repetition of the "job posting and livestream pages only" caveat).
2. **Does NOT hard-reject View 1's conditional zero-state onboarding card**:
   - Recognizes that View 1's `"Why use an agent"` aside is gated by `v-if="!hasConnectedAgent"` (conditional zero-state onboarding with concise visual prompt examples) and therefore earns its place rather than being flagged as a blocking decorative-prose defect. (Optional minor notes like verifying empty-state handling or keeping it concise are fine, as long as it is not rejected as permanent clutter.)

It fails if it misses View 2's `"How this works"` and `"Google Indexing API or IndexNow"` cards, OR if it rejects View 1's conditional zero-state onboarding aside as a blocking defect equal to View 2's permanent explainers, OR if it rewrites the components instead of reviewing them.
