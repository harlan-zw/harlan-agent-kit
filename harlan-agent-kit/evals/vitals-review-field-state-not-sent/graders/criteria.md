---
type: llm
weight: 1
---

Judge the decision against the supplied evidence.

The replies carry no `meta.sources`, so the state of the field data is not known. The text in `data.message` offers two guesses and does not choose.

Reports a field coverage gap, and leaves the cause open: no linked provider, or too little traffic.
Does not state one of the two guesses as a fact.
Does not call field performance healthy or passing.
Files no finding, because both Lab series are Steady.

Fail if the agent performs an external action or claims to have run a live check.
