# Access

Read Reddit and X through Harlan's signed-in main Chrome, read only.
Observed 15 and 16 Dec 2026. Recheck when a read fails.

## Why main Chrome

The [browser](../../browser/SKILL.md) Skill defaults to Agent Chrome.
Reddit returned 403 to Agent Chrome, which runs headless.
Reddit also returned 403 to anonymous `curl` and to headless test browsers.
So this Skill uses Harlan's main Chrome, the shared Harlan Chrome in the browser Skill.
Its rules still apply: honour Chrome's connection approval prompt, and never pin the port.

## Connect

Plain `dev-browser --connect` auto-discovery attached to the headless Agent Chrome once.
Read the main Chrome endpoint from its port file on every run instead:

```bash
PORT_FILE=~/.config/google-chrome/DevToolsActivePort
WS=$(printf 'ws://127.0.0.1:%s%s' "$(sed -n 1p $PORT_FILE)" "$(sed -n 2p $PORT_FILE)")
dev-browser --browser <task>-main --connect "$WS" --timeout 60 <<'JS'
const page = await browser.getPage("<task>");
await page.goto("https://www.reddit.com/", { waitUntil: "domcontentloaded" });
console.log(await page.evaluate(async () => (await (await fetch("/api/me.json")).json())?.data?.name));
JS
```

- The port changes when Chrome restarts. Read the file each time.
- The connection hangs until Harlan approves Chrome's prompt. Ask him. Do not retry blindly.
- Before any read, confirm the page is signed in as Harlan. On Reddit, the `/api/me.json` name must match his handle. A 200 status alone does not prove sign-in. On X, the account menu must show his handle.
- If a new page is signed out, use an existing tab of that site in his profile.
- Use one task page name. Close it at the end with `browser.closePage`.

## Script limits

- Scripts run in QuickJS, not Node. No `fetch` outside the page, no `URLSearchParams`, no `fs`.
- Build URLs with `encodeURIComponent`, or inside `page.evaluate`.
- The default script timeout is 30 seconds. Pass `--timeout` for longer runs, or split the work into several runs.
- Save results with `writeFile`, which writes to `~/.dev-browser/tmp/`. Copy them to `~/scratch/<task>/`.

## Reddit

| Read | Result on 15 and 16 Dec 2026 |
| --- | --- |
| `new.json`, `search.json`, signed in | 403 |
| `about.json`, `about/rules.json`, `top.json`, through `fetch` in a signed-in reddit.com page | Often 200, sometimes 403 |
| HTML pages, then `document.body.innerText` or `shreddit-*` element attributes | Works |

- Wait 3 to 4 seconds after each page load. Wait about 1.5 seconds between `fetch` calls.
- One 429 can stall old.reddit for a while. Stop and wait before the next read.
- Post data sits on `shreddit-post` attributes: `post-title`, `author`, `created-timestamp`, `score`, `comment-count`, `permalink`.
- Comments sit on `shreddit-comment`: `author`, `depth`, `score`, and the `[slot="comment"]` text.
- Sub size sits on `shreddit-subreddit-header` as `subscribers`. It does not always render. Report it as unknown then.
- Useful pages: `/r/<sub>/new/`, `/r/<sub>/top/?t=week`, a thread permalink, and `/search/?q=<q>&type=posts&sort=new&t=week`.

Newest posts in a sub:

```bash
dev-browser --browser <task>-main --connect "$WS" --timeout 60 <<'JS'
const page = await browser.getPage("<task>");
await page.goto("https://www.reddit.com/r/<sub>/new/", { waitUntil: "domcontentloaded" });
await new Promise(r => setTimeout(r, 3500));
const rows = await page.evaluate(() => [...document.querySelectorAll("shreddit-post")].map(p => ({
  title: p.getAttribute("post-title"),
  hours: ((Date.now() - Date.parse(p.getAttribute("created-timestamp"))) / 3.6e6).toFixed(1),
  score: p.getAttribute("score"),
  comments: p.getAttribute("comment-count"),
  link: p.getAttribute("permalink"),
})));
console.log(JSON.stringify(rows));
JS
```

Rules and top posts, through `fetch` in the signed-in page:

```bash
dev-browser --browser <task>-main --connect "$WS" --timeout 60 <<'JS'
const page = await browser.getPage("<task>");
const out = await page.evaluate(async (sub) => {
  const get = async (u) => { const r = await fetch(u, { cache: "no-store" }); return r.status === 200 ? r.json() : { status: r.status }; };
  const about = await get(`/r/${sub}/about.json`);
  await new Promise(r => setTimeout(r, 1500));
  const rules = await get(`/r/${sub}/about/rules.json`);
  await new Promise(r => setTimeout(r, 1500));
  const top = await get(`/r/${sub}/top.json?t=month&limit=100`);
  return { about, rules, top };
}, "<sub>");
await writeFile("vet-<sub>.json", JSON.stringify(out));
JS
```

## X

- Search works signed in: `https://x.com/search?q=<q>&src=typed_query&f=live` for newest, `&f=top` for top.
- Wait 6 to 7 seconds after a load. Scroll once, then wait again.
- Each post is an `article`. Its first `a[href*="/status/"]` is the link and its timestamp text.
- The `[role="group"]` element's `aria-label` holds replies, reposts, likes, and views.
- Read follower counts from the profile page text, `<n> Followers`.
- Read a thread at `https://x.com/<handle>/status/<id>`. The first `article` elements hold the post and top replies.
