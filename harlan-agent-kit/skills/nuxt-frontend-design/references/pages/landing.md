# Landing Page Patterns

Reference: **Stripe**

---

## File Structure

```
index.vue MAX 200 lines
IF section > 50 lines → extract to components/landing/{Section}.vue
```

Components:
- `HeroSection.vue` — title, CTAs, visual
- `FeaturesSection.vue` — bento/grid
- `PricingSection.vue` — tiers
- `CTASection.vue` — final CTA
- `TrustBar.vue` — logos, stats

---

## Nuxt UI Pro Components

| Pattern | Component |
|---------|-----------|
| Hero | `UPageHero` |
| Sections | `UPageSection` |
| Feature grids | `UPageGrid` + `UPageFeature` |
| Pricing | `UPricingPlans` + `UPricingPlan` |
| CTA | `UPageCTA` |
| Logos | `UPageLogos` |

**PROHIBITED**: Reimplementing these patterns manually.

---

## Page Template

```vue
<template>
  <div>
    <LandingHero>
      <template #visual>
        <HeroVisual />
      </template>
    </LandingHero>
    <TrustBar :logos="logos" />
    <FeaturesGrid :features="features" />
    <PricingSection :plans="plans" />
    <CtaSection title="Ready?" :links="ctaLinks" />
  </div>
</template>
```

---

## Hero & Copy Budgets

Keep the first screen scannable and restrained.

- **Above-the-fold cap**: Show at most 5 distinct elements and keep at least 40% open negative space.
- **Navigation**: Limit top nav to 5 links plus 1 primary CTA.
- **Headline (H1)**: Write 2 to 5 words.
- **Subhead**: Write 10 to 18 words.
- **Body blocks**: Keep each marketing paragraph at 35 words or fewer.
- **Surface token coherence**: Bridge embedded demos and third-party widgets to page surface tokens so no foreign chrome breaks the frame.
- **Easter eggs**: Allow 1 to 2 playful brand moments only at page edges (footer, 404, empty state). Keep core flows clean.

---

## Best Practices

**Show, don't tell:** the rule lives in "Every Element Earns Its Place" in [SKILL.md](../../SKILL.md). On a landing page, the hero shows the product working as a silent demo.

**Logos:** Figma, Linear, Notion (not IBM, Oracle).

**Psychology:**
- Enterprise tier anchors Pro ($999 makes $49 feel cheap)
- Specific stats: "$640B+ processed" not "trusted by thousands"
- Verb-first CTAs: "Start building" not "Get started"

**Social Proof:**
- B2B: Logo bar
- Consumer: Avatar stack + count
- High-trust: Named testimonials with photos

**Dev Products:**
- Code that actually runs
- Language tabs (Python, Node, Ruby)
- Styled terminal output
