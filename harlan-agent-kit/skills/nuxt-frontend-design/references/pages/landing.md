# Landing Page Patterns

## File Structure

Keep `index.vue` at or under 200 lines. Extract any section over 50 lines into `components/landing/{Section}.vue` (`HeroSection`, `FeaturesSection`, `PricingSection`, `CTASection`, `TrustBar`).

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

## Hero & Copy Budgets

Keep the first screen scannable and restrained:

- **Above-the-fold cap**: At most 5 distinct elements and at least 40% open negative space.
- **Navigation**: At most 5 links plus 1 primary CTA.
- **Headline (H1)**: 2 to 5 words.
- **Subhead**: 10 to 18 words.
- **Body blocks**: 35 words or fewer per marketing paragraph.
- **Surface token coherence**: Bridge embedded demos and third-party widgets to page surface tokens so no foreign chrome breaks the frame.
- **Easter eggs**: 1 to 2 playful brand moments only at page edges (footer, 404, empty state). Keep core flows clean.

## Best Practices

- **Show, don't tell**: Rule in "Every Element Earns Its Place" in [SKILL.md](../../SKILL.md). On a landing page, the hero shows the product working as a silent demo.
- **Logos**: Use real customer logos or omit the bar. Never invent placeholder brand bars.
- **Pricing & proof**: Anchor Pro with an Enterprise tier (`$999` frames `$49`). Use specific stats (`"$640B+ processed"`, never `"trusted by thousands"`). Write verb-first CTAs (`"Start building"`, never `"Get started"`).
- **Social proof**: Logo bar for B2B, avatar stack + count for consumer, named testimonials with photos for high-trust.
- **Dev products**: Runnable code, language tabs, and styled terminal output.
