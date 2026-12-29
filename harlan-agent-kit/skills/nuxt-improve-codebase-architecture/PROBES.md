# Probes

Cheap searches that found real faults in large Nuxt codebases. Each one starts an investigation. A match is not a finding until you read its callers.

## Start with history

A repeated fix is the best evidence of a missing seam.

| Probe | What it shows |
| --- | --- |
| `git log --oneline --grep '^fix' -- <dir>`, grouped by cause | The same fault fixed once per call site |
| A `fix` that touched one adapter: search the others for the same query | The API got the fix, and chat did not |
| The same function name or a near-identical file in two repositories | One site got the fix, and the other did not |
| `git log --diff-filter=D -- tests scripts` | A guard that was deleted while comments still cite it |

## State and data

| Probe | Fault |
| --- | --- |
| For each stored flag or status that gates a branch, find its writer | The writer was removed, so the branch never runs |
| Compare each literal in a status check with the values that the column can hold | A branch that waits for a value nobody writes |
| `Record<string, ...>` whose keys belong to a known union; two tables that share 3 or more ids | Diff the keys. A missing id fails in silence |
| One classification field read for a label and for a decision | It answers two questions. Split it |
| One business number computed in both TypeScript and SQL | Two owners, and one is stale |
| `as unknown as`, `as never`, `z.custom<T>()` at a provider or database edge | A cast that hides a contract change |
| `0`, `-1`, or `''` that means "not measured" | Absent data shown as a real value |
| An instant, a UTC day, and a provider's reporting day, all as `string` | One passed for another. They are three types |

## Failure and money

| Probe | Fault |
| --- | --- |
| `.catch(() => [])`, or a `catch` that logs and returns empty | A failure shown as "no data". Worst where the empty value turns a guard off |
| Every caller of a paid client: where is the budget proof? | A spend path with no meter |
| Two or more awaited writes to ownership, entitlement, or money tables | A crash between them leaves a half-finished change |
| Each way that a job can end | One path skips the settle step |
| A limit held by the platform beside the limit it must serve | `max_retries` lower than the job's own `tries` |

## Access

| Probe | Fault |
| --- | --- |
| List the credentials that reach each route group: session, API token, OAuth, admin view | A Team token that can change its owner's account |
| Lookups by hostname, slug, or email | A row from another tenant |
| A tenant that the server reads from the session | A second tab changes it, and the first tab writes to the wrong tenant |

## Surface

| Probe | Fault |
| --- | --- |
| Handler return type against the schema that the client parses | A field that the parse removes, so the UI never shows it |
| A config key: declared, read, bound on the platform, passed by the deploy workflow | A documented switch that does nothing |
| Exports with no importer in the whole workspace. `ripast unused --exports local` misses these | Dead code that still looks supported |
| Trace one addition and one removal of a kind through the code | Places that the compiler does not force, and stored rows of a removed kind |
