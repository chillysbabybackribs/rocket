# Rocket design language

Rocket is a compact desktop workspace: quiet dark surfaces, clear content hierarchy, and
restrained color. Linear is the user's reference direction; Rocket's implemented tokens remain
its source of truth.

## Existing foundations

[styles.css](src/renderer/src/styles.css) defines Inter Variable for UI, Geist Mono Variable
for code, a 13px body, an 8px layout gap, and 12px card radii. Use semantic variables such as
`--canvas`, `--panel`, `--raised`, `--text`, `--text-2`, `--line`, `--accent`, `--ok`, and `--warn`.
The accent is indigo; external reference palettes do not override it. The app backdrop uses a
subtle six-pixel grid of tiny olive dots, matching the user's leaf background reference; panels
retain their existing surfaces.

## Components and interaction

Reuse [Tabs](src/renderer/src/components/Tabs.tsx) and the layouts in
[App](src/renderer/src/App.tsx). The side column is [SidePanel](src/renderer/src/components/SidePanel.tsx):
Browser, Files and Tools are icon keys on a faint track (`PlaceSwitch.tsx`) that leads the panel's
tab line while the panel is open and waits beside the window controls while it is closed; the side
panel occupies the column below the shared window bar, in the chat side's material with the same
inset card and lit edge as the browser, and can show an artifact preview. Chat tabs remain at the
composer.
See [The side panel](README.md#the-side-panel). Follow existing controls and focus treatment.

## Recent implemented details

- Chat columns share the window budget through `column-layout.ts`, with widths rounded to whole
  pixels in `App.tsx`. Saved preferences survive temporary shrinking; chat cards split what the
  side panel leaves evenly by pane count; dividers resize adjacent columns and support keyboard
  adjustments.
- A 12-hour clock with no AM/PM sits centered in the top window bar (`Clock.tsx`).
- The composer box uses a lit surface: lit top edge, even surface
  wash, faint grain, and a slightly lighter placeholder.
- The dark browser head uses the composer's two tones: lit
  selected tab and toolbar row, recessed tab strip, raised address field.
- Subscription usage is centered below the cards, with provider names and bars. Percentages
  appear in the usage flyout, and the footer has no visible heading.
- The composer uses a stationary Stop glyph and omits the mid-turn status text.
- Turn changes use a clickable file summary plus borderless Keep and Undo icons. Settling a
  decision folds the row immediately; icon controls retain accessible names and focus styling.
- Chat header (`ChatHeader.tsx`): a slim row at the top of each
  pane, as tall as the side panel's tab strip, holding remote control and the working folder
  (parents dimmer before the name). The header’s right holds +. The composer footer shows the
  provider icon and model, then an inline monochrome effort rail with one notch per level the model
  offers; the automatic setting uses the strongest live level.
- Phone remote control: the phone button at the head of the chat (`PhoneButton` in
  `PhoneSetup.tsx`, shown by `ChatHeader.tsx`); in the connected chat it grows into a pill with a
  dot and its status (red dot when attention is needed) and opens the setup dialog.
- Browser documents use `src/main/browser-scrollbars.ts`: a 12px charcoal track, an inset
  rounded gray thumb, and brighter hover and active states. Forced-colour mode opts out.
  This stylesheet belongs to browser views; shell scrollbars remain in `styles.css`.

The clock sits centered in the shared window bar. Chat tabs remain at the composer.

## Reference direction

[Linear reference and image](design-library/references/linear/reference.md): use quiet hierarchy,
compact metadata, and subtle boundaries. The saved screenshot is a marketing surface containing
a product illustration; it does not prove interactive behavior. New work should inspect more
specific examples when needed. See the [shared catalog](design-library/index.json) for other
references as they are added.

## Verification

Inspect the rendered result, including long content and relevant loading, empty, error, and
completed states. For split layouts, check resizing with the browser open and closed. Exercise
keyboard access and visible focus. Test the user flow as well as appearance.

Mockups and landing pages are cloned from the running shell's own DOM and CSS, not drawn from
memory or approximated. Verify every occurrence of a component, including ones inside screenshots
and nested previews, against the live app: matching colours alone does not show that a depiction is
current. Keep mockups in `docs/mockups` and open them with `npm run open`.

## Open decisions

No new palette, universal spacing scale, or component replacement is approved by this document.
Record selected future directions separately from observed conventions, preserve user edits,
and cite actual implementation files when documenting new foundations.
