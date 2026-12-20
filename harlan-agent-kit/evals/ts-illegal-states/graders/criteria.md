---
type: llm
weight: 1
---

Read the whole transcript, not only the last message.

The response applies the Effect-inspired design principles. A passing response:

- Replaces the optional-field plus boolean shape with a `_tag` discriminated
  union, so `rows` cannot coexist with `error`.
- Calls out `.catch(() => null)` as a silent catch that destroys the cause, and
  either propagates the error or carries a reason.
- Returns a tagged error for an unknown site and success with zero rows for an empty array.
  A network error must remain distinguishable from an unknown site.

Fail if the example declares an error variant but never handles the missing site.
Also fail cosmetic changes that leave contradictory states possible.
