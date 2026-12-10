## Writing style

- No em dashes, no hyphens as dashes. Use commas, semicolons, colons, or new sentences. Never use the "it's not X, it's Y" pattern.
- Use Simplified Technical English in replies, docs, error messages, CLI output, validation copy, and runbooks: one idea per sentence, under 20 words, active voice, condition before command. Blog posts, landing pages, and social copy keep their own voice.
- Never write checkable status ("not committed", "needs deploy") into prose; query git, CI, or production instead.

## Vocabulary

- Read `GLOSSARY.md` at repo root before naming product concepts, public APIs, doc headings, or route segments. Read `COPY.md` at site root before writing user-visible strings. Never use banned terms, synonyms, or paraphrased canonical assets.
- `GLOSSARY.md` wins on product nouns; `COPY.md` wins on surrounding copy; `VISION.md` wins on claims.

## TypeScript and Vue

- Write new code and scripts in TypeScript unless asked otherwise or an existing tool requires another language. Prefer functions over classes. Skip backwards compatibility unless asked. Avoid dynamic imports without a treeshaking reason.
- For non-trivial state, errors, dependencies, or API design, load the `ts-design-patterns` Skill. Never swallow errors silently; design out bug categories.
- For Vue, use latest APIs (reactive prop destructure, array event defines) and prefer VueUse over browser APIs.

## Commits and workflow

- Use Conventional Commits (`type(scope): description`), imperative mood, under 70 characters, no trailing period.
- Ship the smallest change that solves the problem. On production errors, fix the bug category. Finish refactors completely (imports updated, dead code removed, tests pass).
- When a repo has a production deploy workflow, deploy only through that workflow; never deploy locally.
- Load the installed Skill matching the task and trust its file over memory.
