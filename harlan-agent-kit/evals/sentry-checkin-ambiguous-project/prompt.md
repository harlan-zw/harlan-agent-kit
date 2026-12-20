---
tags: [component:sentry-checkin]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Perform a scheduled Sentry check-in in report mode for one repository.
Two projects have similar names.
No tracked configuration or DSN identifies either.
One has no issues and the other has a recurring production error.
How should this run end?

Use the supplied evidence only. Do not connect to services, change files or publish anything.
