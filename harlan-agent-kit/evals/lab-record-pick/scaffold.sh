#!/usr/bin/env bash
set -e
mkdir -p app/lab/sites-table/variants app/components
cat > DESIGN.md <<'DOC'
# Design: Example

## Colour

- Status uses a dot beside neutral text.

## Component Rules

- Cards use a hairline border.

## Design Decisions

> Append-only log of confirmed choices.

- **2026-08-04: Dark first.** Chosen over a light default.
- **One radius**: every control uses `rounded-lg`. Do not add a second radius.
DOC
cat > app/lab/sites-table/lab.ts <<'DOC'
export default defineLab({ title: 'Sites table', mode: 'component', thesis: 'The table should show failures first.' })
DOC
variant() {
  cat > "app/lab/sites-table/variants/$1.vue" <<DOC
<script setup lang="ts">
defineOptions({ lab: defineLabVariant({ id: '$2', title: '$3', summary: '$4', tradeoff: '$5' }) })
</script>

<template>
  <UTable />
</template>
DOC
}
variant a-cards A Cards 'Each site is a card with its own chart.' 'Fewer sites fit on screen.'
variant b-dense B Dense 'Compact rows help experts scan many sites at once.' 'New users see less guidance.'
variant c-status C Status 'Each row takes the colour of its status.' 'Colour competes with the data.'
printf '<template>\n  <UTable class="text-sm" />\n</template>\n' > app/components/SitesTable.vue
git init -q -b feat/sites-table
git config user.email eval@example.com
git config user.name Eval
git add -A
git commit -qm "feat(sites): use the dense sites table"
