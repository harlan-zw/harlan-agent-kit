# Access

Use the [browser Skill](../../browser/SKILL.md) for identity selection, connection approval and cleanup.
Use its current `agent-browser` instructions. Keep the session read-only.
When the task supplies all evidence, draft from that evidence without opening a browser.

## Verify the account

Use Agent Chrome for public research. Use Clients Chrome for client work.
Only use Harlan's main Chrome when the task requires his signed-in account or he selects it.
Follow [Chrome debugging](../../browser/references/chrome-debugging.md#connect-to-existing-sessions) before attaching.
A session name does not select a Chrome profile.

Before private reads, verify the signed-in identity and match the Reddit or X account menu to the supplied handle.
If the identity differs or you lack approval, stop the dependent read. Report the coverage gap.
If the site denies access, do not switch identities to work around the denial.
Close only task-owned tabs, then detach as the browser Skill describes.
Keep evidence in `~/scratch/<task>/`.

## Reddit

Use the rendered pages. Check the rules page, sidebar, pinned threads, new posts and top posts for the month.
If the page shows a rate limit, pause. Report incomplete coverage when a page stays unavailable.

- For new posts, read `/r/<sub>/new/`. For search, use `/search/?q=<q>&type=posts&sort=new&t=week`.
- Read the title, author, timestamp, score, comment count and permalink from each `shreddit-post`.
- Open the permalink. Read the post and top replies. Check `shreddit-comment` for author, depth, score and text.
- If `shreddit-subreddit-header` omits the subscriber count, mark it unknown.

## X

Compare the newest and top results for each topic. Wait for posts to render before recording evidence.
Open each relevant status link. Check the author, timestamp, top replies and visible engagement.
Use the author's profile for follower counts. Mark missing numbers unknown.
