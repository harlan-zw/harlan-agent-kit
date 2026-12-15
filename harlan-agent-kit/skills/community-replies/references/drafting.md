# Drafting

Help first. Write the reply a knowledgeable peer would write.

## Answer the asker

- List each question the asker asked. Map each one to a line in the reply.
- Answer what they asked, not a nearby question.
- When the asker shares a workflow, add to it. Say where the addition fits, for example "add one thing to step 1".

## Product mentions

- Most replies mention nothing about the product.
- Mention it only where it directly answers the question. At most 3 mentions per batch.
- Disclose ownership every time: "I built" or "I made".
- Add a link only where the venue allows links.
- Never present the product as a neutral recommendation.

## Links and tracking

- Use `?ref=<platform>-<campaign>`, for example `?ref=reddit-techseo`. Keep it short and readable.
- Check that the product strips the parameter after it records it. gscdump.com does.
- Where a sub bans referral links, use the bare URL.
- At most 1 Reddit comment with a link per day, across all subs. Count today's links in the [posting log](../SKILL.md#posting-log) first.
- Space Reddit link posts 2 to 3 days apart. Use the log's last link date per sub. Write fresh text for each sub.
- When the budget is spent, keep the draft, drop the link, or hold it. Give the earliest date it fits.

## Facts

- Use only facts from the approved facts list. Keep its wording and its scope.
- Name the source when a reader would ask for it.
- Never invent experience, results, or numbers. Never imply Harlan did something he did not report.
- Label a correlation as a correlation.
- Never overclaim the product. Examples from gscdump:
  - It cannot reveal queries Google hides for privacy.
  - The 1,000-row table cap hides queries, not clicks.
- When a draft needs a fact the list lacks, leave a `[SLOT: ...]` and mark it for Harlan.

## Voice

- Load the installed Brundlefly `im-part-human` Skill and run it on every draft.
- If it cannot load, run `pnpm sync:skills` from Harlan Agent Kit. If it still cannot load, apply these rules by hand and mark the note "voice pass not run".
- Friendly and casual. Write in Harlan's voice, as he would type it.
- No em dashes. No hyphens used as dashes.
- No AI tells: "Here's why", "Great question", "I hope this helps", "Let's dive in", tidy three-part lists.
- Keep replies short. Two to four short paragraphs on Reddit. One or two on X.
- Post titles are plain: "<product>: <what it does>". No domains in titles.

## Format checks

- X reply: weighted length under 280. A URL counts as 23. An emoji counts as 2. A newline counts as 1. See [tweet](../../tweet/SKILL.md) Gotchas.
- Reddit: draft for the Markdown editor. Put a blank line between paragraphs.
- Reddit: put line-separated items in a list. Single line breaks collapse.

## Editing Harlan's own draft

- Fix typos and grammar. Keep his phrases and his order.
- Flag overclaims and facts not on the list. Do not silently rewrite them.
- Flag unclear intent, for example a reply that extends someone's workflow but does not say which step.
- Show the edited text and list each change in one line.
