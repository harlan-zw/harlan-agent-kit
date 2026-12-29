# Measure coordination

Count how often the same four short prompts occur. These include necessary approvals.
Do not infer wasted time or a shared pull request from matching words.

## Prepare the input

Use the same sources for each seven-day window. Record the start, exclusive end and time zone.
Select the first human message in each top-level turn, including archived sessions.
Exclude subagents, automated requests, tool results and duplicate records.
If a source cannot distinguish human turns, report the gap and omit that source.

From each source, pipe one JSON object per line directly into the counter. Keep raw text out of saved reports.
Use a stable session ID prefixed by source, Unix milliseconds and the original prompt.

~~~jsonl
{"session":"a/42","time":1798457020000,"text":"Merge as ready"}
{"session":"b/42","time":1798457090000,"text":"Merge continue"}
~~~

From the Skill directory, run `node --experimental-strip-types scripts/coordination.ts` with that stream on standard input.
It prints only aggregate counts. The example gives two matching turns in one group.

## Read the counts

Divide `matchingTurns` by `turns`. If there are no turns, report insufficient data.
Match whole prompts only. Ignore case, spaces, apostrophes, commas, periods, question marks and exclamation marks.

- `continue` counts “Continue”.
- `whatsNext` counts “What's next”.
- `mergeContinue` counts “Merge continue”.
- `mergeAsReady` counts “Merge as ready”.

Group the two merge phrases by time. Each group ends three minutes after its first prompt, including the endpoint.
`multiSessionGroups` counts groups with at least two sessions. `groupedMergeTurns` counts all merge prompts in those groups.
Compare separate windows before attributing changes to a workflow.
