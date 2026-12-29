# Yishan UI system

Yishan Kanban uses a compact macOS desktop visual system. New UI should reuse
the shared tokens in `src/renderer/src/styles/tokens.css` rather than adding
page-specific values.

## Foundations

- Spacing uses the 4px grid: `--space-1` through `--space-6`.
- Controls use `--control-height-sm/md/lg` and `--radius-control`.
- Menus and dialogs use `--radius-menu`, `--radius-dialog`, and the matching
  elevation token.
- Text, surface, and border colors use semantic aliases such as
  `--text-primary`, `--surface-panel`, and `--border-control`.
- Focusable controls keep the shared `--focus-ring` treatment.

## Typography hierarchy

- Level 1 (`--font-level-1`) is for page titles and top-level tabs, including
  project, Plan, Today/Important, and Settings tabs.
- Level 2 (`--font-level-2`) is for kanban names and section headings.
- Level 3 (`--font-level-3`) is for task titles and equivalent entity rows such
  as note outline items, habits, tags, search results, and data rows.
- Level 4 covers descriptions, secondary navigation and controls.
- Level 5 covers dates, counts, tags and other metadata.
- Small, medium (default), large and extra-large each define all five sizes
  in tokens.css. Medium uses 13, 13, 12.5, 11.5 and 10.5 CSS pixels respectively.
- Compact calendar summaries may reduce Level 3 typography where their fixed
  geometry requires it; they remain the explicit exception rather than a new
  hierarchy level.

Theme source variables remain authoritative. Semantic tokens deliberately
reference them so a theme change updates components without component-specific
overrides. Danger and warning colors remain independent semantic colors.

The shared control palette must derive from `--primary` and `--primary-hover`.
Never assign the brand hex directly to `--control-primary`; neutral themes may
use the brand default, while colored themes must retain their own hue.

## Component rules

1. Prefer an existing component class before introducing a new variant.
2. A component owns layout; tokens own its visual constants.
3. Use text-only menu items where the product already uses text-only actions.
4. Portal menus use `.app-floating-menu` so they inherit elevation, theme, and
   stacking behavior.
5. Do not use navigation color to communicate danger, warnings, or disabled
   state.

## Control inventory and variable selection

`tokens.css` defines defaults, `theme.css` maps the active palette, and
`controls.css` applies the field and action rules. Use a local custom property
on the smallest relevant container when a control needs different density.
Portals mounted under body must carry their own context class.

| Context | Default geometry | Variables and behavior |
| --- | --- | --- |
| Navigation and compact tools | 24px, icon button 26px | `--control-height-sm`, `--control-icon-size`, `--control-radius-compact`. Keep hit areas and overflow measurements aligned. |
| Settings, floating panels and secondary actions | 28px minimum | `--control-height-md`, `--font-control`, `--control-padding-inline`. Dense panels use `--control-padding-compact`. |
| Menu actions and dialog buttons | 30px minimum | `--control-height-action`, `--control-weight`. Override `--action-height` on the action group. |
| Dialog, connection and habit forms | 34px minimum | `--control-height-lg`, `--font-body`. Override `--field-height`, `--field-font` and `--field-padding` locally. Textareas own their vertical space. |
| Native single selects | Same height as adjacent fields | `--select-reserve`, `--select-inset`, `--select-arrow-size` default to 30, 10 and 12px. Reduce them together in dense menus. Multi-select lists retain native behavior. |
| Checkbox, radio, switch, slider and color well | 14px form choices | `--control-choice-size` sizes form choices. Keep native range, file and color behavior and switch track geometry. |
| Inline titles, note tools, search bars, statistics selectors and calendar cells | Content-specific | Keep local dimensions and transparent editing surfaces. Share theme and focus feedback. Composite date/time inputs draw one ring around the wrapper. |

Use `--radius-control` for ordinary fields and actions. The body of an idle
field uses `--field-fill`, `--field-edge`, `--text-primary` and `--field-placeholder`.
Hover uses `--control-border`. Focus uses `--control-primary` and `--focus-ring`.
Use `--control-outline` for keyboard focus on buttons. Set `aria-invalid` on
invalid fields to apply the danger treatment. Disabled actions use
`--control-disabled-opacity`; read-only values remain legible.

Primary actions use `--control-primary` and `--control-primary-hover`.
Secondary actions use `--control-soft` and `--control-soft-hover`. Confirmation
cancel buttons use `--action-neutral`. Destructive buttons use
`--action-danger` and `--action-danger-hover`. Preserve semantic colors for
status indicators. Use `--control-transition` for fields and honor reduced motion.

## Core surfaces

- Sidebar actions, project tabs, and view tabs share the same quiet/hover/active
  interaction hierarchy; active state is stronger than hover state.
- Kanbans use the large radius and panel elevation. Cards use the small radius
  and a lighter elevation so hierarchy remains visible without heavy borders.
- Embedded child cards and Schedule rows remain visually flat because their
  hierarchy is already communicated by their container.
- Motion uses the shared fast/normal durations and is suppressed when the
  operating system requests reduced motion.

## Secondary surfaces

- Dialogs use the dialog radius and dialog elevation; menus and popovers
  use the menu radius and menu elevation.
- Search rows and habit rows use a quiet hover fill instead of adding shadows.
- Statistics cards use panel surfaces, while individual metrics use a subtle
  inset surface so numbers remain the visual focus.
- Form controls inside dialogs and editors share the same border, focus ring,
  height, and disabled treatment as Settings.

## Notes and Calendar

- Notes applies the shared system to the outline, editor chrome, toolbars, and
  transient controls. The block document remains governed by the narrowly
  scoped editor theme so content behavior is unaffected.
- Calendar chrome uses shared panel surfaces and navigation controls. The time
  grid, overlap lanes, fixed two-line event summaries, and truthful event
  geometry remain unchanged.
- Month and week event summaries retain their compact low-elevation treatment;
  detail and overlap popovers use the standard raised surface.

## Semantic states

- Primary theme color communicates navigation, selection, and constructive
  actions such as restoration.
- Warning color communicates active focus, snoozed reminders, and attention
  states without borrowing the destructive palette.
- Danger color is reserved for destructive actions, missed/error states, and
  validation failures. Keep the confirmation surface neutral and highlight the destructive action and irreversible warning.

## Device-local theme editor

The Mac theme is stored in the existing SQLite app_state entry `theme_settings`.
The optional `ThemePalette.appearance` is device-local JSON. It adds no schema,
S3, Go Kernel or Swift field. Display density, font size, kanban dimensions and
navigation remain separate. A palette without appearance keeps the existing
color and three brightness values. Conversion derives equivalent workspace,
panel and card colors when editing the new options. Opening a preview never
writes a workspace setting. Save commits the normalized palette and selection.
Cancel, reload and workspace changes discard the preview.

The resolver in `domain/appearance.ts` takes the palette and system mode as
inputs. Inherit by removing a key from `overrides`. Navigation feeds the sidebar,
top and bottom bars. Workspace feeds kanbans, fields, documents and floating
surfaces. General panels share the kanban layer, which supplies the background under the card fill.
Use the nearest region's ink, muted and accent variables on text. Keep danger,
warning, status and entity colors independent. The editor adjusts generated
ink against each resolved background with a contrast target of 4.5 to 1.

| Setting | Meaning and fallback |
| --- | --- |
| mode, base, tint | Light by default, optional dark or system. Base #f8f9fa with no accent tint. |
| contrast, divider | Relative surface contrast 50 and separator strength 35 on a 0–100 scale. |
| radius, shadow, shade | Radius scale 6px (0–12), elevation intensity 30, backdrop opacity 19% (0–50). |
| adjustments | Device-local theme JSON keyed by region. Optional hue in degrees (0–359, inherited when absent). Signed lightness, saturation and text contrast offsets from −100 to 100, default zero. Applied after legacy blending. No shared schema or sync fields. |
| kanbanOpacity (legacy) | Device-local theme JSON. Blend the kanban background over the workspace, 0–100%, default 100%. Text and controls stay opaque. |
| cardStyle, cardOpacity | List 0%, soft 58% for automatic light cards and 48% otherwise, solid 100%. Explicit opacity overrides the style until a style is selected. |
| doneFade, strike, dateStyle | Completed text fade 50% (0–80), strike enabled, dates in plain text. |
| fieldBorder, buttonStyle, kanbanMark | Field edge 14%, soft secondary buttons and a kanban color dot. |
| overrides | Empty by default. Only named six-digit hex region colors are accepted. |

Portable theme files contain `format` (yishan-theme-1), `title` and `palette`.
Import is a draft operation. Limit input to 64 KiB and normalize before preview.
