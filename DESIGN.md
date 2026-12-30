---
name: mml
description: A customizable workspace for tracking media.
colors:
  background: '#181825'
  foreground: '#cdd6f4'
  card: '#1e1e2e'
  primary: '#b4befe'
  primary-foreground: '#11111b'
  secondary: '#313244'
  muted: '#262738'
  muted-foreground: '#a6adc8'
  destructive: '#f38ba8'
  border: '#36364c'
  input: '#45475a'
  rating: '#f9e2af'
  success: '#a6e3a1'
  accent-purple: '#cba6f7'
typography:
  body:
    fontFamily: 'Inter Variable, sans-serif'
    fontSize: '14px'
    lineHeight: 1.5
  heading:
    fontFamily: 'Manrope Variable, sans-serif'
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: '-0.035em'
rounded:
  sm: 'calc(0.5625rem - 4px)'
  md: 'calc(0.5625rem - 2px)'
  lg: '0.5625rem'
  xl: 'calc(0.5625rem + 4px)'
components:
  button-primary:
    backgroundColor: '{colors.primary}'
    textColor: '{colors.primary-foreground}'
    rounded: '{rounded.md}'
    height: '2.25rem'
    padding: '0 0.625rem'
  button-secondary:
    backgroundColor: '{colors.secondary}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.md}'
    height: '2.25rem'
  card:
    backgroundColor: '{colors.card}'
    textColor: '{colors.foreground}'
    rounded: '{rounded.xl}'
---

# Design System: mml

## Overview

**Creative North Star: "Personal media workspace"**

A practical, customizable media workspace combines a curated library's artwork with a quiet control room's clarity. Support both information-dense tables and visual card or poster views; users choose how they work.

**Key Characteristics:**

- Dark, restrained surfaces with lavender emphasis.
- Compact controls and clear hierarchy for frequent tasks.
- Media artwork alongside configurable views.

## Colors

The incumbent palette maps semantic roles to Catppuccin Mocha. Use primary lavender for emphasis and focus, muted text for supporting information, and rose for destructive actions. Rating gold, success green, and purple provide specific accents. The authoritative values live in `src/routes/app.css`; frontmatter records the main shared tokens.

## Typography

Inter Variable is the 14px body face. Manrope Variable is the display face for headings and the brand. Base heading sizes are 32px, 22px, and 16px for h1–h3; the brand is 28px with weight 850 and tighter tracking. The sign-in heading scales with viewport width.

## Layout

The sign-in screen uses a 48% artwork column and an adjacent form, stacking at 760px and below. Dashboard navigation moves to a fixed bottom bar at 820px and below. Horizontal watching cards scroll when needed. Inputs, selects, and textareas use 16px text at 600px and below.

## Elevation & Depth

Dark surfaces, borders, and subtle rings distinguish layers. Shared cards and outline buttons use Tailwind's `shadow-xs`; active default tabs use `shadow-sm`. The mobile sign-in artwork uses an inset fade into the background.

## Shapes

The shared base radius is 0.5625rem, with derived small through extra-large radii. Buttons and fields use medium rounding; cards and dialogs use extra-large rounding; badges are pill-shaped. Borders and rings define controls without relying on strong shadows.

## Components

- **Buttons:** Primary, secondary, outline, ghost, destructive, and link variants; default height 36px, with 24px, 32px, and 40px size options. Focus and invalid states use rings; disabled controls reduce opacity.
- **Inputs:** Full-width, 36px high with input-colored border, medium rounding, muted placeholder, and focus or invalid rings.
- **Cards:** Card-colored surface, subtle ring, extra-large rounding, and default 24px vertical spacing; small cards use 16px.
- **Badges:** Compact 20px-high pills with primary, secondary, destructive, outline, ghost, and link variants.
- **Dialogs:** Centered popover-colored panels with a subtle ring, extra-large rounding, 24px padding, and a close control.
- **Navigation:** Tabs indicate the active view; dashboard navigation adapts into a bottom bar on smaller screens.

## Do's and Don'ts

### Do:

- **Do** retain customization and support both dense table and visual card/poster presentations.
- **Do** use semantic color tokens and visible keyboard focus states.
- **Do** honor reduced-motion preferences for optional animation.

### Don't:

- **Don't** make a single display density or view format mandatory.
- **Don't** communicate destructive actions or important states by color alone.
