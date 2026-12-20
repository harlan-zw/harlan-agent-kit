# Static HTML fallback (non-Nuxt repos)

Use this fallback only when the target repository has no Nuxt or web dev server.

1. Write one self-contained HTML file to `~/scratch/<slug>-lab.html`. Edit no repository files.
2. Pull the product's real CSS tokens into `:root` and `[data-theme="dark"]` with a working light/dark toggle.
3. Show `Today` alongside variants `A`, `B`, `C` with short reply handles (`A`, `B`, `C` or `1A`, `1B`), concept notes, honest trade-offs, and a mark on your pick.
4. Show the full design at rest (no scroll reveals) and respect `prefers-reduced-motion`.
5. If drawing on a `<canvas>`, watch `<html>` theme changes with a `MutationObserver`.
6. Open the `file://` URL once with a task-named `agent-browser` session to verify light and dark screenshots, console errors, and card overflow, then reply with the local file path and your picks.
