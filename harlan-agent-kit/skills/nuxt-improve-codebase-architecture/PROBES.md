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
| A status that is repaired again and again: list every stored state, and ask which rescue covers it | Each fix names the shape of the last incident. The next shape stays stuck |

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
| For each trigger or hook that bumps a revision, list the writers of the watched columns | A writer that leaves the matching row behind, so the record locks itself |
| A success value with an optional `gaps?`, `truncated?` or `warnings?` | A caller drops it, and a partial answer reads as whole. Make it required |
| Every place that compares two periods or two snapshots | A change that is only missing data. Require proof that both are complete |
| A selector and its worker that filter by different rules | A row that is picked, dropped and picked again for ever |
| One rule in TypeScript and in SQL, or in two engines: run both on the same odd inputs, and on a row computed by hand | A parity test can copy the fault |
| A provider's list used as an emptiness check | The list is wider than the tenant, so a neighbour's item hides the gap |
| A deny list of tables, names or APIs | It misses the next one. Derive it from the schema, or search for siblings of the same age |

## Failure and money

| Probe | Fault |
| --- | --- |
| `.catch(() => [])`, or a `catch` that logs and returns empty | A failure shown as "no data". Worst where the empty value turns a guard off |
| Every caller of a paid client: where is the budget proof? | A spend path with no meter |
| Two or more awaited writes to ownership, entitlement, or money tables | A crash between them leaves a half-finished change |
| Each way that a job can end | One path skips the settle step |
| A limit held by the platform beside the limit it must serve | `max_retries` lower than the job's own `tries` |
| For each status that turns a customer off, list every writer | A writer that matches error text such as `/403\|auth/`, and counts another provider's failure |
| A refused credential: whose fault is it, the person's or ours? | A rotated client secret that reads as "access revoked" for every user |
| An owner's budget that is read inside a loop over their items | Each item takes the whole share |
| A replacement of stored data by a fresh read | An empty answer that wipes good history. Compare before the write |
| Provider state that only a webhook changes | One lost event is wrong for ever. A pull must be able to repair it |
| A send-once key: can the event happen twice for that key? | The second notice never goes out |
| For each `instanceof` in a catch, find what the production runtime throws | A test that throws the Node class proves nothing on Workers |
| A bulk action: run it with one more row than the statement limit | It works in every test and fails in production |

## Access

| Probe | Fault |
| --- | --- |
| List the credentials that reach each route group: session, API token, OAuth, admin view | A Team token that can change its owner's account |
| Lookups by hostname, slug, or email | A row from another tenant |
| A tenant that the server reads from the session | A second tab changes it, and the first tab writes to the wrong tenant |
| For each check that compares an email or a name with a list, find every writer of that column | Somebody else can write the value that grants the right |
| Every route that calls one destructive function: compare their checks | The third path has neither guard |
| For each credential a person can create, find where they see it and end it | A key that outlives the access that made it |
| For each `can(x)` in the UI, name the row that the server checks | The page asks about the current tenant, and the server about the item's tenant |
| Each promise on the privacy page against the delete path, table by table | Data that a deletion leaves behind |

## Surface

| Probe | Fault |
| --- | --- |
| Handler return type against the schema that the client parses | A field that the parse removes, so the UI never shows it |
| A config key: declared, read, bound on the platform, passed by the deploy workflow | A documented switch that does nothing |
| Exports with no importer in the whole workspace. `ripast unused --exports local` misses these | Dead code that still looks supported |
| Exports whose only importer is a test | A dead rule that looks alive because it is tested |
| Send each client an HTML 502, and an answer with one new word | A gateway page read as a contract error, or an old client that stops on a new value |
| Each failure in every output format | `--json` that skips a question, or changes the exit code |
| For each script named `check`, `test` or `validate`, name the workflow that runs it | A check that nobody runs |
| Trace one addition and one removal of a kind through the code | Places that the compiler does not force, and stored rows of a removed kind |
