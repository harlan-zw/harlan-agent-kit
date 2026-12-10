# Motion & Animation

One choreographed entrance beats scattered micro-interactions. Prefer springs over arbitrary easing curves.

## Should This Animate At All?

Frequency decides whether to animate:

| Frequency | Decision |
|-----------|----------|
| 100+ times/day (command palette, keyboard shortcuts, primary actions) | No animation. Repeated keyboard actions must feel instant. |
| Tens of times/day (hover, list navigation, tab switches) | Minimal: ≤ 150ms or none. |
| Occasional (modals, drawers, toasts, dropdowns) | Standard animation. |
| Rare / first-time (onboarding, empty states, celebrations) | Room for delight. |

If an animation only "looks cool" on a frequent control, delete it.

## When to Use What

| Technique | Use Case |
|-----------|----------|
| CSS `transition` | Hover, color, simple transforms, rapidly re-triggerable UI (toasts, toggles); retargets mid-animation |
| CSS `@keyframes` | Spinners, ambient loops, one-shot states where restart from frame zero is acceptable |
| `motion-v` (`modules: ['motion-v/nuxt']`) | Entrance choreography, scroll reveals (`{ once: true }`), stagger, interruptible gestures |
| `mcp__motion__generate-css-spring` | CSS `linear()` spring timing functions |

**Interruptibility rule**: Use CSS transitions, never `@keyframes`, when the user can re-trigger the element mid-flight.

## Staggered Entrance Pattern

Start from `scale: 0.95` + `opacity: 0` (never `scale: 0`), trigger one shared named variant on the parent with `:in-view-options="{ once: true }"` so children stagger together, wrap with `MotionConfig reduced-motion="user"`, and cap total stagger time at 500ms:

```vue
<script setup lang="ts">
const listVariants = {
  hidden: {},
  visible: {
    transition: { staggerChildren: 0.08 }
  },
}
const itemVariants = {
  hidden: { opacity: 0, y: 16, scale: 0.95 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.4, ease: 'easeOut' }
  },
}
</script>

<template>
  <MotionConfig reduced-motion="user">
    <Motion initial="hidden" while-in-view="visible" :variants="listVariants" :in-view-options="{ once: true }">
      <Motion v-for="item in items" :key="item.id" :variants="itemVariants">
        <ItemCard :item="item" />
      </Motion>
    </Motion>
  </MotionConfig>
</template>
```

## Spring Timing Guide

Use `mcp__motion__generate-css-spring` with these starting targets:

| Feel | Duration | Bounce | Use Case |
|------|----------|--------|----------|
| Snappy | 0.2s | 0.1 to 0.2 | Buttons, toggles, micro-interactions |
| Normal | 0.3 to 0.4s | 0.2 to 0.3 | Cards, modals, panels |
| Dramatic | 0.5 to 0.8s | 0.3 to 0.4 | Hero entrances, reveals |
| Slow | 1s+ | 0.1 | Subtle ambient elements |

## Lightweight Media Stack

Prefer native web primitives over heavy runtime media:

- Reach first for inline vector SVG, transparent WebP cutouts, CSS `linear()` springs, `animation-timeline`, and View Transitions.
- Avoid looping `<video>`, Lottie runtimes, and decorative `<canvas>` layers when CSS or SVG delivers the same motion with lower weight.
- Keep decorative animations off the main thread so scroll and input stay responsive.

## PROHIBITED (when motion-v available)

- Raw `@keyframes` for entrance animations, manual delay classes for stagger, or `cubic-bezier` approximations of springs
- `transform: scale(0)` as an entry state; start from `scale(0.95)` + `opacity: 0`
- `ease-in` on UI entrances (dropdowns, modals, popovers); reserve `ease-in` for exits only
- Animating `filter: blur()` or layout properties (`height`, `width`, `top`, `left`)

## Duration Rules

Check the active theme's `Motion` line first; these are defaults:

| Duration | Use Case |
|----------|----------|
| 100 to 150ms | Instant feedback (press, toggle, color shift) |
| 200 to 300ms | State changes (menu, tooltip, hover) |
| 300 to 500ms | Layout changes (accordion, modal, drawer) |
| 500 to 800ms | Entrances (page load, hero reveal) |

Set exit durations to ~75% of entrance durations.

## Easing Without Springs

Use exponential ease-out curves when CSS springs are unavailable:

```css
--ease-out-quart: cubic-bezier(0.25, 1, 0.5, 1); /* refined default */
--ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1);  /* snappy, confident */
```

- **Default**: Avoid bounce and elastic curves; overshoot pulls attention away from content.
- **Exception**: Tactile/playful themes (`clay`, `kinetic-paper`, `teenage-engineering`) may use bounce when specified in the theme's `Motion` line.
- **Discrete cadence (`steps()`)**: Use `steps(n, end)` (for example `animation: idle-frames 800ms steps(4, end) infinite`) for mechanical, flip-book, or stop-motion brand voices.

## Reduced Motion

Wrap the app or section in `<MotionConfig reduced-motion="user">`; `motion-v` then suppresses spatial transforms automatically while opacity transitions still run. Pair every hand-rolled CSS animation or transition with a `@media (prefers-reduced-motion: reduce)` crossfade fallback (see [craft-rules.md](../craft-rules.md)). Preserve functional indicators (progress bars, spinners, focus rings) without spatial motion.

## Perceived & Runtime Performance

- Target `<80ms` for instant micro-interaction feedback; start transitions or skeletons immediately on load; use optimistic UI for low-stakes mutations (never payments or destructive actions).
- Animate only `transform` and `opacity`; animate accordion height via `grid-template-rows: 0fr → 1fr`.
- Apply `will-change` only when animation is imminent (`:hover`, `.animating`), never permanently.
- Limit parallax to 2 to 3 transform-only layers max. Cap total stagger at 500ms.
