---
name: ts-design-patterns
description: "Apply Harlan's Effect-inspired TypeScript design principles. Use for non-trivial state, errors, dependencies, module boundaries, or API design, and after a production error, where a guard at the failure site would leave the category open."
license: MIT
---

# TypeScript Design Patterns

Effect-inspired, without an Effect dependency.

- **Make illegal states unrepresentable.** Give each `_tag` variant only the fields valid for that state.
  If an operation requires one variant, narrow at the caller and accept only that variant.
- **Make the check return the proof.** A guard that returns `void` or `boolean` can be forgotten. Return a branded value that only the guard can create, and require it downstream: access, spend, admission, a lease.
- **Require the harmful choice.** An optional security, spend, retry, or concurrency argument fails open. Make it required and give "none" a name.
- **One definition per closed vocabulary.** Put each fact about an id in one `satisfies Record<Id, Definition>` table. Derive subsets from it. Import the union when a package owns the ids.
- **Errors as values.** Return a tagged `Err` for each expected domain failure and `Ok` for success.
  Propagate unexpected and infrastructure errors. Prefer `.catch()` when handling promise rejections.
- **No silent catches.** `.catch(() => null)` hides failures. Handle (log, surface, fallback with reason) or propagate. Swallow only genuinely ignorable failures, with a comment saying so.
- **Parse, don't validate.** Parse untrusted input once at the boundary into a precise type; trust it inward. Stored JSON, queue messages, and provider responses are untrusted too. A cast is not a parse.
- **Failed, empty, and zero are different.** `[]` or `false` after a failed read is a wrong answer. Give "could not read" and "not measured" their own variants.
- **Explicit dependencies.** Pass clients, config, clock as args. No hidden singletons, no import-time side effects.
- **Pure core, effectful shell.** Side effects at the edges, decision logic pure data-in/data-out.
- **Design out the bug.** After a production error, find the design that kills the whole category. Prefer a type or structural change; guard at the failure site only when no design change exists.

## As a review rubric

When reviewing TS, score against each principle and report only violations that change behaviour or block testing. A class that wraps state with no illegal-state risk is a style note, not a finding; a `catch` that swallows a network failure is a finding.
