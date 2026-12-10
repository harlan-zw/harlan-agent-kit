# Micro Interactions

Interactive states, press feedback, and control behavior.

## The Eight Interactive States

Design all eight states on every interactive element (never hover without focus):

| State | Treatment |
|-------|-----------|
| Default | Base styling |
| Hover | Subtle lift or color shift (pointer only, `hover:hover`) |
| Focus | Visible `focus-visible` ring (never `focus` alone; never `outline: none` without replacement) |
| Active | Pressed in, one-frame response |
| Disabled | Reduced opacity, non-interactive |
| Loading | `USkeleton` matching loaded shape, or `UButton :loading` |
| Error | Error border, icon, message below field |
| Success | Brief non-blocking confirmation (`useToast()`) |

## Hover & Focus

Use short CSS transitions (`≤ 150ms` for frequent controls, or a generated `linear()` spring for rare feature cards). Avoid neon glow halos on hover. Always use `focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2` so keyboard users see focus without mouse-click rings.

## Button Feedback

Every pressable surface responds within one frame. Pick one press shape per project from the theme's `Motion` or `Key Patterns` line; never mix both on one element:

- **Scale (`0.95` to `0.98`)**: Flat, glass, or digital themes (`frost`, `zen`, `neon`, `devtool`). Larger than `0.95` looks broken.
- **TranslateY (`1px`)**: Tactile themes (`clay`, `kinetic-paper`, `teenage-engineering`, `blueprint`).

**Asymmetric press/release**: For deliberate commitment controls (hold-to-delete, long-press), make press slow and linear (`2s linear`) while the user decides, and release fast (`200ms ease-out`) so the system snaps back immediately.

### Tactile Depth Grammar

Match elevation to control role:

- **Clickable controls sit proud**: Give buttons, toggles, and segmented triggers a subtle top highlight or shadow so they invite a press.
- **Text inputs sit recessed**: Use an inner shadow or deeper fill so fields read as wells waiting for text.
- **Data tables stay flat**: Keep rows, cells, and icons monochrome and unraised so numbers scan cleanly without competing chrome.

## Origin-Aware Popovers

Anchor popovers, dropdowns, tooltips, and menus to scale from their trigger, never from center (only viewport-centered modals keep `transform-origin: center`):

```css
[data-reka-popper-content-wrapper] > * {
  transform-origin: var(--reka-popper-transform-origin);
}
```

Extend Nuxt UI slot styles in `app.config.ts` (`UPopover`, `UTooltip`, `UDropdownMenu`) rather than writing one-off classes.

## Tooltip Skip-Delay

Delay the first tooltip ~400ms, then open adjacent tooltips immediately via `skipDelayDuration` (~`delayDuration - 100ms`; leaving `0` defeats the pattern):

```vue
<UApp :tooltip="{ delayDuration: 400, skipDelayDuration: 300 }" />
```

## Loading, Async & Destructive Actions

- **Skeletons**: Match the loaded layout footprint with `USkeleton` so nothing shifts.
- **Optimistic updates**: Update UI immediately for low-stakes mutations and restore snapshot on failure.
- **Empty states**: Use `<UEmpty>` with acknowledgment, value, and next action (see [ux-writing.md](ux-writing.md)).
- **Forms**: Always pair visible `<label>` elements with fields (never placeholders as labels). Validate on blur with `UForm` + Zod (exception: password strength). Place errors below fields linked via `aria-describedby`.
- **Destructive actions (Undo > Confirm)**: Remove immediately, show an undo toast, and commit deletion after expiry. Reserve confirmation dialogs for truly irreversible, high-cost, or batch actions.

## Keyboard & Gestures

- **Roving tabindex**: One tabbable item per control group with arrow-key movement (`UTabs`, `URadioGroup` include this; implement it on custom Reka UI groups).
- **Skip links**: Provide a visually hidden `<a href="#main-content">Skip to main content</a>` that appears on focus.
- **Gesture discoverability**: Peek swipe actions from the edge and always provide a visible menu fallback. Never hide functionality behind hover-only or gesture-only triggers.
