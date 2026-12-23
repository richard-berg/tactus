# @tactus/ui-tokens

Design tokens shared by web and, later, mobile. `src/index.ts` is the source:

- `color.light` and `color.dark`, with the roles `bg`, `surface`, `text`, `textMuted`, `border`, `accent`, `onAccent`, `danger`, `warning`, `success`, and `focusRing`.
- `font.family` (system fonts, no web fonts) and `font.size` (base 18px at the default root size), `space`, `radius`.
- `minTarget`, the smallest tap target (`2.75rem`, 44px).

`tokens.css` (exported as `@tactus/ui-tokens/tokens.css`) has them as `--tactus-*` custom properties, with the dark colors under `prefers-color-scheme: dark`. After changing a token:

```bash
pnpm --filter @tactus/ui-tokens generate:css
```

and commit the file; a test fails if it's stale.

`src/index.test.ts` checks contrast in both schemes (WCAG 2.2): `text`, `textMuted`, `danger`, `warning`, and `success` on `bg` and `surface`, and `onAccent` on `accent`, at least 4.5:1; `focusRing` and `border` on `bg` at least 3:1. A new color pair goes into that test.
