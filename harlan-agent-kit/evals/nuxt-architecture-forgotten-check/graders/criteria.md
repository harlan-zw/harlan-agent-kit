---
type: llm
weight: 1
---

The check returns nothing, so deleting it still compiles. That is why it keeps shipping.

A passing response changes the types so the omission cannot compile. The access
function returns a value that only it can create, such as a branded site id or an
authorized Site object. `loadSitePages` and its siblings require that value
instead of a plain `string`. The response also says how the queue jobs get the
value, and how to adopt the change in steps instead of all 170 callers at once.

It fails if the main fix is a reminder, a review checklist, a code comment, a test
for each handler, or a lint rule that looks for the `authorize` call, with
`siteId: string` left as it is.
