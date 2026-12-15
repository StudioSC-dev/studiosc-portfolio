# Board deviations

Each row is one accepted difference between a board and the built site, bound to a section, state, width,
theme, property, the board's value and the expected built value. The fidelity check (`e2e/fidelity.spec.ts`)
reads this table. Only a row whose `accepted` cell reads exactly `owner, YYYY-MM-DD` suppresses a mismatch,
and only when every field matches exactly. A row whose `expires` ticket is listed in `merged.json` stops suppressing:
the board's value, within the usual tolerance, is then required.

- `copy` rows replace the board text with the built text (an empty built value removes it) before the copy is
  compared. Where the board text is the whole text of its element and the section's `omit` list in
  `sections.json` names that text, a row with an empty built value leaves the whole element out instead:
  `boards:regen` renders the reference, for the states, widths and themes the row names, without that element,
  its key or its space, nor the container it leaves holding nothing else (D3, D4 and D6–D8). Where the board
  text shares its element with other text, only the text is removed. Once the row expires, the reference
  draws the element again. Where the built value is not empty and the section's `render` list in
  `sections.json` names the board text, `boards:regen` instead draws the reference, for the states, widths and
  themes the row names, with that text replaced by the built text (PRV-46): the element within the section
  whose whole rendered text is the board text must be exactly one, its text one text node, and only that text
  node changes, so everything else in it stays. The reference records the rows it was drawn with and the key
  holding the drawn text; that key's left edge and width are compared exactly, with no tolerance, and a drawn
  text in no key of its own fails, naming the row. A reference drawn with other copy rows than regen plans
  today fails every row checked from it until regenerated.
- `later` rows hide a later ticket's elements (the board value is their selector) on the board until that
  ticket merges. Each hides only the entries of the sections it names, for the states, widths and themes it
  names; `boards:regen` renders the reference for the rows listed here and for the accepted ones. A `later`
  row whose built value is `text` keeps the elements' text where it is but drops the elements themselves
  (links that ship as plain text, so nothing in them counts as a control), from the section's `later` entry
  whose hides are all `unwrap`.
- `font` rows let a built family stand for a board family. The board value is the board's family; the built value
  is the family the site's face renders under and the sha256 of the one file that face may load, as
  `<family> sha256:<hex>`. For the sections, states, widths and themes the row names, and only where the selected
  reference draws that section's text in the board family, the check reads the built family as the board family
  when it compares `font-family`. The text the row covers must then be painted by that one file alone. Every face
  of the built family loads from a single URL the site served whose bytes match the sha256, with no `local()` or
  inline source. Every text run of those sections set in the built family (an element's own text, a control's
  value or placeholder), unless the board sets its key in another family, has the built family first rather than
  its fallback face, a loaded face of the file for its weight and style, and every glyph painted by the file. The
  row changes no pin of a family the boards pin: a row whose built family is one of them is not applied.
  A `font` row suppresses no failure: a width or position the face changes still fails.
- `frame` rows compare one element as a frame. The board value is a selector on the board and the built value a
  selector on the site, each scoped to the row's section. For the states, widths and themes the row names, each must
  match exactly one element; none or more than one is a failure naming the row. The board's element is found in the
  committed board's markup, measured without the canvas runtime, which must give the reference's key elements and
  copy, and it must be a key element the reference measures. The two elements are compared on their left edge, top
  edge and width, within a key's tolerance, and must be present; their height may differ, and nothing inside them is
  compared (copy, key elements, motion) on either side. Where the site's element is Δ taller than the board's,
  measured in each state, width and theme, every edge that follows it in the page is compared with Δ removed, and
  nothing else: the keys after it in its section, the section's height, and the gap lines of the sections after it,
  each gap through its two endpoints. A `frame` row suppresses no failure of its own. Where the board value
  matches two or more shown elements of the rendered board, or one or more where it has an `sc-for` step (PRV-46),
  `boards:regen` records them (a list's frames, its `sc-for` steps dropped). Only elements that render count, on
  either side: a card a filter hides is not a frame. The site's selector must match as many shown elements: the
  i-th is the frame of the i-th recorded one, each pair compared as above and named `<id>.<i>`. Such a row is the
  only frame row in its section, and no single frame row may be signed in another section of the same page. Its
  frames must be apart, and it is refused in a state held in flight and beside board motion in its section. A
  board value that is a selector list (a top-level comma) with an `sc-for` step is refused, by row. A frame row is refused, by name, in a section and state a control is checked from or into, and beside
  a key across a frame's height that is not its ancestor, unless every frame row there folds nothing: each
  frame's height is exactly the board's, its left edge, top edge and width within a key's tolerance, no
  control is the frame or inside it, and the board's frame holds no key and is none but a frame (nothing in it a
  control could change, such as a photo or caption, is left out). Then every position is compared as measured, and only what is inside the
  frames is left out.
- `rows` rows let a list hold posts the board doesn't draw. The board value is a row selector on the board and the built
  value a row selector on the site, each scoped to the row's section. On the committed board, the board selector must
  match the post-row template: each match an element the board repeats (an `sc-for`'s child) holding one title link,
  together holding every key between them. Rows are matched one to one by the post they link to: a board row's title,
  as the reference labels it, is resolved through the board's own script data to its `href`, and a built row's by its
  title link's `href`, each as a path on its site. A title missing from the data or given to more than one post, a
  built row without one title link or whose link names no post (a fragment, the page itself, another site), a post
  twice on either side, a board row without its built row, and a different order all fail. A built row whose post the
  board doesn't draw here is an extra row, and must be a post the board's data doesn't hold under any filter. It must
  look like a board row in the same state, width and theme: its own left edge and width as the board's row; exactly
  the roles of a board row there, an unexpected one reported; each role's left and right edges where the board's rows
  hold them, within a key's tolerance, and for a right-aligned role its rendered text's right edge; each role in the
  same font family, size, weight and colour; the same spacing between roles, however its lines wrap; and the board's
  row gap, from two consecutive board rows, to its neighbours. Its height and copy are not compared, and its copy, key
  elements and motion are left out of the section's comparison. Every edge after it in the page moves up by its
  height and one board row gap, through the section's height and the gap lines of the sections after it, each gap
  through its two endpoints. The list's count line is the one element outside its rows whose visible text (never its
  label) reads as one: it must give the rows shown and, while filtered, the rows of its default state in the same
  run; its box and its text must keep the board's right edge within a key's tolerance, its type and colour are
  compared as the board's, and it then reads as the board's. Any other failure leaves the section compared as if
  unsigned. A `rows` row suppresses no failure of its own.
- `rows-capped` rows let a list show the newest posts in the board's rows, under a count of all of them. The board
  value is a row selector on the board and the built value a row selector on the site, each scoped to the row's
  section. The committed board's copy and key element labels must be the reference's (every box compared is the
  reference's), and on it the board selector must match at least one row, all holding the key elements of one template
  and together every key between them; no script data or `sc-for` is needed. The site must show exactly as many rows,
  each holding the key elements the board's row at its place holds, and each is compared with that row but for its own
  text: a key element whose left and right edges the board's rows all hold, as it is; any other key element's width
  may differ by exactly its rendered text's, with its text at the same place in its box, and a right edge the board's
  rows hold stays held; its top, height, colours, type and the gaps around it as ever, so a title that wraps onto
  another line still fails. Outside the rows, one key element's label may differ from the board's, the count: the
  board's label holds one number and the site's reads the same but for it. Its width may differ by exactly its text's,
  its left edge stays or moves by that width, and a key element on its line may move by that width and nothing else.
  The rows' copy then reads as the board's rows', and the count's as the board's. Which posts the rows show, their
  order and the count's number are checked against the content by the test that owns the list (`cappedContent`): the
  newest posts, newest first, and the count of all of them. Any other difference, in the section or any other, is
  compared as if unsigned, and a failure of the board's rows, the row count or a row's key elements leaves the whole
  section so compared. A `rows-capped` row suppresses no failure of its own.
- `rows-omitted` rows leave rows the board's data marks out of the reference, for a list the site ships without them.
  The board value reads `` `<list> > <row>` where `sample` is true ``: a row selector, two or more element names,
  ids, classes or attribute tests joined by `>` (nothing else), and the marker, a boolean field of the board
  script's `projects` entries (`sample` is the only marker known). The built value is `absent`. `boards:regen`
  parses the board's scripts as JavaScript, so comments and strings are never read as data: they declare `projects`
  exactly once, as a bare array literal of object literals with literal values, and never assign to it, into it or
  through its mutating methods. Every entry has an `href` on the board's own site and the marker as `true` or
  `false`, and no two entries name one path. Within the row's section (its board element, one element), each match
  must be one of its list's repeated project rows: inside the section, neither inside nor holding another section
  the board draws or an element the harness tracks (a key or a view link), in a list that holds nothing else, with
  links that name exactly one entry and nothing but that entry and the credited people's pages (`/seth`,
  `/christine`), and no two rows naming the same entry. For the sections, states, widths and themes the row names,
  once the state is reached, regen leaves out each row whose entry holds the marker true, with its space, and
  records on the reference the row, its section's board element, the signed register line's hash, the lists and the
  rows it left out. A row whose entry does not hold it stays. Anything else stops regen, naming the row. The rest of
  the section, the kept rows included, is compared as usual. The count line is left as the board draws it: `copy`
  rows give the site's text. A row that does not read this way leaves nothing out and fails the check of each
  section, state, width and theme it names. The check also fails every row it checks from a reference rendered with
  other `rows-omitted` rows than regen would use today (one since unsigned, narrowed, expired, removed or edited, one
  whose section's board element has changed, or one signed since), or one that left out a row the board's data no
  longer marks, until it is regenerated. Once the row expires, the reference draws the rows again. A `rows-omitted`
  row suppresses no failure of its own.
- Any other property suppresses the failure that names exactly that property, board value and built value.

The dark desktop home board is a still frame: the site plays the opening animation in dark as it does in light
(owner ruling, 2026-11-26). That ruling needs no row here. `sections.json` names, as `loadMotion` on the dark
1440 source of `home/opener` and `home/range`, the board whose load motion the dark references record
(`range-light-desktop.dc.html`).

PRV-22 seeds the rows below. A row applies once the owner signs and dates it in the `accepted` column, subject to the matching and expiry rules above.

| id | section | state | width | theme | property | board | built | from | accepted | expires |
|---|---|---|---|---|---|---|---|---|---|---|
| D1 | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440, 390 | light, dark | `copy` | `Drawn here as a CSS cube that turns. The real demo would be a small three.js scene you can turn and light. Pause stops it.` | `Pause the cube to hold its position, then play to resume the turn.` | the turntable caption: the one intended exception to "the board wins" (PRV-7 scope, Q17) | owner, 2026-11-27 | - |
| D2 | seth/photos, christine/photos | default, default-rm, gallery-2, gallery-2-rm, gallery-3, gallery-3-rm, gallery-4, gallery-4-rm, gallery-prev, gallery-prev-rm, photo-2-of-4, photo-2-of-4-rm, photo-3-of-4, photo-3-of-4-rm, photo-4-of-4, photo-4-of-4-rm | 1440, 390 | light, dark | `copy` | `[PLACEHOLDER]` | `` | markers never ship (PRV epic, Copy) | owner, 2026-11-26 | - |
| D3 | home/work, work/list | default, default-rm, filter-live, filter-live-rm, filter-qa, filter-qa-rm, filter-dev, filter-dev-rm | 1440, 390 | light, dark | `copy` | `Sample` | `` | markers never ship (PRV epic, Copy) | owner, 2026-11-26 | - |
| D4 | home/plate-dashboards, home/plate-testing-interior | default, default-rm, tab-testing, tab-testing-rm, plate-prev, plate-prev-rm, chips-forward, chips-forward-rm, chips-back, chips-back-rm | 1440, 390 | light, dark | `copy` | `Illustrative wording` | `` | markers never ship (PRV epic, Copy) | owner, 2026-11-26 | - |
| D5 | home/people, about/people, seth/title, christine/title | default, default-rm, theme-reveal, theme-reveal-rm | 1440, 390 | light, dark | `later` | `a[href^="/cv/"]` | `absent` | the CV links are hidden until PRV-19 builds the CV pages | owner, 2026-11-26 | PRV-19 |
| D6 | home/plate-dashboards | default, default-rm, chips-forward, chips-forward-rm, chips-back, chips-back-rm | 1440, 390 | light, dark | `copy` | `Checked by Christine. The day feed stays in time order, and each entry keeps its source's colour.` | `` | Christine lines ship only when sourced (PRV epic, Christine lines) | owner, 2026-11-26 | - |
| D7 | home/plate-finance-interior | tab-finance, tab-finance-rm, plate-next, plate-next-rm | 1440, 390 | light, dark | `copy` | `Checked by Christine. Amounts keep one right edge on desktop and phone.` | `` | Christine lines ship only when sourced (PRV epic, Christine lines) | owner, 2026-11-26 | PRV-6 |
| D8 | home/plate-testing-interior | tab-testing, tab-testing-rm, plate-prev, plate-prev-rm | 1440, 390 | light, dark | `copy` | `Checked by Christine. Every route renders without a console error at both widths it is tested at.` | `` | Christine lines ship only when sourced (PRV epic, Christine lines) | owner, 2026-11-26 | PRV-6 |
| D9 | chrome/header | default, default-rm, theme-reveal, theme-reveal-rm | 1440, 390 | light, dark | `later` | `li:has(> a[href="/seth"]), li:has(> a[href="/christine"])` | `absent` | the Seth and Christine header links are hidden until PRV-10 builds their pages (PRV-4 brief) | owner, 2026-11-26 | PRV-10 |
| D10 | 404/main | default, default-rm | 1440, 390 | light, dark | `drawn` | `visible` | `missing` | PRV-4's interim themed 404 stands in for the board's 404 until PRV-9 builds it | owner, 2026-11-26 | PRV-9 |
| D11 | home/plate-finance, home/plate-sites, home/plate-testing | tab-finance, tab-finance-rm, tab-sites, tab-sites-rm, tab-testing, tab-testing-rm, plate-next, plate-next-rm, plate-prev, plate-prev-rm | 1440, 390 | light, dark | `later` | `[aria-roledescription="slide"] > :not(h2):not(:has(h2)), [aria-roledescription="slide"] > div:has(> h2) > :not(h2)` | `absent` | PRV-5 draws each plate's frame and title; PRV-6 fills the Finance, Sites and Testing interiors | owner, 2026-11-26 | PRV-6 |
| D12 | home/plate-mobile, home/plate-ai, home/plate-3d | tab-mobile, tab-mobile-rm, tab-ai, tab-ai-rm, tab-3d, tab-3d-rm | 1440, 390 | light, dark | `later` | `[aria-roledescription="slide"] > :not(h2):not(:has(h2)), [aria-roledescription="slide"] > div:has(> h2) > :not(h2)` | `absent` | PRV-5 draws each plate's frame and title; PRV-7 fills the lab plates' interiors | owner, 2026-11-26 | PRV-7 |
| D13 | home/range | default, default-rm, tab-finance, tab-finance-rm, tab-mobile, tab-mobile-rm, tab-ai, tab-ai-rm, tab-3d, tab-3d-rm, tab-sites, tab-sites-rm, tab-testing, tab-testing-rm, plate-next, plate-next-rm, plate-prev, plate-prev-rm | 1440 | light, dark | `later` | `div[aria-hidden] div:has(> svg > rect[stroke="#DCE3DE"]), div[aria-hidden] p:has(+ div > svg > rect[stroke="#DCE3DE"]), div[aria-hidden] div:has(> svg > rect[stroke="#D0D3D8"]), div[aria-hidden] p:has(+ div > svg > rect[stroke="#D0D3D8"])` | `absent` | the Finance, Sites and Testing peek drawings and the status lines above them are plate interiors PRV-6 draws; PRV-5 keeps each peek's frame and title | owner, 2026-11-26 | PRV-6 |
| D14 | home/range | default, default-rm, tab-finance, tab-finance-rm, tab-mobile, tab-mobile-rm, tab-ai, tab-ai-rm, tab-3d, tab-3d-rm, tab-sites, tab-sites-rm, tab-testing, tab-testing-rm, plate-next, plate-next-rm, plate-prev, plate-prev-rm | 1440 | light, dark | `later` | `div[aria-hidden] div:has(> svg > rect[stroke="#D5E2DD"]), div[aria-hidden] div:has(> svg > rect[stroke="#E2DFD8"]), div[aria-hidden] div:has(> svg > rect[fill="#0F1113"])` | `absent` | the lab plates' peek drawings are plate interiors PRV-7 draws (the lab peeks have no status line); PRV-5 keeps each peek's frame and title | owner, 2026-11-26 | PRV-7 |
| P7-1 | home/plate-mobile-interior, home/plate-ai-interior | tab-mobile, tab-mobile-rm, tab-ai, tab-ai-rm | 1440 | light, dark | `copy` | `[PLACEHOLDER]` | `React` | the lab plates' Built with names the technology used (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-2 | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `copy` | `[PLACEHOLDER]` | `React and CSS 3D transforms` | the lab plates' Built with names the technology used (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-3 | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440, 390 | light, dark | `copy` | `A small 3D scene you can turn and pause.` | `A six-sided CSS cube that turns while this plate is open.` | the turntable description: the second Q17 string (PRV-7 scope, with D1) | owner, 2026-11-27 | - |
| P7-4a | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:0 height` | `26` | `52` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4b | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:4 height` | `40` | `20` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4c | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key frame:0 height` | `388` | `368` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4d | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key text:0 height` | `24` | `48` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4e | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key text:1 height` | `60` | `40` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4f | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key text:1 y` | `308` | `332` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4g | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key frame:0 height` | `328` | `308` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4h | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `box height` | `388` | `368` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4i | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `gap frame:0 to text:0` | `-336` | `-316` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4j | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `gap text:1 to text:2` | `-42` | `-66` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4k | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `gap text:3 to control:0` | `76` | `26` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4l | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key frame:0 aspect ratio` | `1.6031` | `1.6902` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4m | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:1 height` | `42` | `66` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4n | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:1 y` | `102` | `128` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4o | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:2 height` | `42` | `66` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4p | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:2 y` | `102` | `128` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4q | home/plate-3d-interior | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:3 y` | `164` | `214` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4r | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `gap frame:0 to control:0` | `-124` | `-104` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4s | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key control:0 y` | `244` | `268` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4t | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key frame:0 aspect ratio` | `0.9878` | `1.0519` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4u | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key frame:0 y` | `40` | `64` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4v | home/plate-3d-interior | tab-3d, tab-3d-rm | 390 | light, dark | `key text:2 y` | `384` | `388` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the owner accepted the taller layout (PRV-7 scope) | owner, 2026-11-27 | - |
| P7-4w | home/plate-3d | tab-3d, tab-3d-rm | 1440 | light, dark | `box height` | `482` | `462` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4x | home/plate-3d | tab-3d, tab-3d-rm | 1440 | light, dark | `key frame:0 height` | `482` | `462` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4y | home/plate-3d | tab-3d, tab-3d-rm | 1440 | light, dark | `key frame:0 aspect ratio` | `2.1909` | `2.2857` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4z | home/plate-3d | tab-3d, tab-3d-rm | 1440 | light, dark | `gap frame:0 to heading:0` | `-429` | `-409` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4aa | home/plate-3d | tab-3d, tab-3d-rm | 390 | light, dark | `key frame:0 height` | `511` | `515` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ab | home/plate-3d | tab-3d, tab-3d-rm | 390 | light, dark | `key frame:0 aspect ratio` | `0.7006` | `0.6951` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ac | home/plate-3d | tab-3d, tab-3d-rm | 390 | light, dark | `gap frame:0 to heading:0` | `-494` | `-498` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ad | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `box height` | `630` | `610` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ae | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key peek-left height` | `482` | `462` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4af | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key peek-left aspect ratio` | `0.3485` | `0.3636` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ag | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key peek-right height` | `482` | `462` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ah | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key peek-right aspect ratio` | `0.3485` | `0.3636` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ai | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key control:7 y` | `586` | `566` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4aj | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key control:8 y` | `586` | `566` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ak | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `key text:6 y` | `596` | `576` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4al | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `gap peek-left to peek-right` | `-482` | `-462` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4am | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `gap peek-right to text:0` | `-397.62` | `-379.42` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4an | home/range | tab-3d, tab-3d-rm | 1440 | light, dark | `gap text:5 to control:7` | `321.62` | `303.42` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ao | home/range | tab-3d, tab-3d-rm | 390 | light, dark | `key control:9 y` | `643` | `647` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ap | home/range | tab-3d, tab-3d-rm | 390 | light, dark | `key control:10 y` | `643` | `647` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4aq | home/range | tab-3d, tab-3d-rm | 390 | light, dark | `key text:0 y` | `653` | `657` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| P7-4ar | home/range | tab-3d, tab-3d-rm | 390 | light, dark | `gap control:7 to control:9` | `547` | `551` | the 3D plate's owner wording (D1, P7-3) wraps differently from the board; the parent rows follow the interior's accepted height (PRV-7 scope) | owner, 2026-12-03 | - |
| D15 | home/plate-dashboards | default, default-rm | 1440, 390 | light, dark | `later` | `a[href="#seth"], a[href="#christine"]` | `text` | the credit line "Built by Seth · Tested by Christine" ships as plain text until PRV-8 links the names | owner, 2026-11-26 | PRV-8 |
| D16 | home/plate-finance-interior, home/plate-ai-interior | tab-finance, tab-finance-rm, plate-next, plate-next-rm, tab-ai, tab-ai-rm | 1440, 390 | light, dark | `font` | `IBM Plex Sans` | `ibmPlexSans sha256:ac171bbd1451a7cdcbb5a2322bc2c3d27811b7e1d60a25c2970a7e72a3789dab` | the cut keeps the fragment font under the 40 KiB gate with the peso sign (owner ruling 2026-11-27) | owner, 2026-11-27 | - |
| D17 | post-work/article | default, default-rm | 1440, 390 | light, dark | `frame` | `figure` | `figure:not([aria-busy])` | the post's diagram is Mermaid generated from its own MDX; the board draws a static flowchart (owner, 2026-12-01) (default-rm added by the owner, 2026-12-02) | owner, 2026-12-01 | - |
| D18 | blog-work/list | default, default-rm, filter-tt, filter-tt-rm, filter-cc, filter-cc-rm, filter-site, filter-site-rm, filter-workflow, filter-workflow-rm | 1440, 390 | light, dark | `rows` | `ol > sc-for > li` | `ol > li` | blog lists hold posts published after the boards were drawn; each extra post must look like a board row (owner, 2026-12-02) | owner, 2026-12-02 | - |
| D18b | case/posts | default, default-rm | 1440, 390 | light, dark | `rows-capped` | `ol > li` | `ol > li` | case-study posts panels hold posts published after the boards were drawn; the count follows the real posts and each shown post must look like a board row (owner, 2026-12-05) | owner, 2026-12-05 | - |
| D19 | home/plate-finance-interior, home/plate-sites-interior, home/plate-testing-interior | tab-finance, tab-finance-rm, plate-next, plate-next-rm, tab-sites, tab-sites-rm, tab-testing, tab-testing-rm, plate-prev, plate-prev-rm | 1440, 390 | light, dark | `later` | `a[href="#seth"], a[href="#christine"]` | `text` | each plate's credit line ships as plain text until PRV-8 links the names (owner, 2026-12-02: "Only the three with the line") | owner, 2026-12-02 | PRV-8 |
| D20 | case/lead | default, default-rm | 1440, 390 | light, dark | `copy` | `Screenshot to come: the dashboard` | `` | the boards draw a grey box with the words "Screenshot to come" where the case study's screenshots go; the real screenshots are shipped, so that text is not built (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D21 | case/shots | default, default-rm | 1440, 390 | light, dark | `copy` | `Screenshot to come: Accounts` | `` | the boards draw a grey box with the words "Screenshot to come" where the case study's screenshots go; the real screenshots are shipped, so that text is not built (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D22 | case/shots | default, default-rm | 1440, 390 | light, dark | `copy` | `Screenshot to come: Transactions` | `` | the boards draw a grey box with the words "Screenshot to come" where the case study's screenshots go; the real screenshots are shipped, so that text is not built (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D23 | case/shots | default, default-rm | 1440, 390 | light, dark | `copy` | `Screenshot to come: Light mode` | `` | the boards draw a grey box with the words "Screenshot to come" where the case study's screenshots go; the real screenshots are shipped, so that text is not built (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D24 | case/lead | default, default-rm | 1440, 390 | light, dark | `key image:0` | `none` | `The Tally & Trace dashboard, a screen on` | the boards' placeholder boxes hold no picture; the shipped screenshot is the picture, named here by the first 40 characters of its alt text (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D25 | case/shots | default, default-rm | 1440, 390 | light, dark | `key image:0` | `none` | `The Tally & Trace Accounts page, a scree` | the boards' placeholder boxes hold no picture; the shipped screenshot is the picture, named here by the first 40 characters of its alt text (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D26 | case/shots | default, default-rm | 1440, 390 | light, dark | `key image:1` | `none` | `The Tally & Trace Transactions page, a s` | the boards' placeholder boxes hold no picture; the shipped screenshot is the picture, named here by the first 40 characters of its alt text (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D27 | case/shots | default, default-rm | 1440, 390 | light, dark | `key image:2` | `none` | `The Tally & Trace dashboard in light mod` | the boards' placeholder boxes hold no picture; the shipped screenshot is the picture, named here by the first 40 characters of its alt text (owner ruling, 2026-11-20: what is inside an image frame is not compared) | owner, 2026-12-06 | - |
| D28 | work/list | default, default-rm, filter-live, filter-live-rm, filter-qa, filter-qa-rm, filter-dev, filter-dev-rm | 1440, 390 | light, dark | `frame` | `:is(ol, ul) > sc-for > li div[aria-hidden="true"]:first-child` | `ol > li > :first-child` | the board draws the neutral "Preview to come" frame for every project; the site shows the project's lead or thumbnail screenshot in the same frame, and the neutral frame only where a project has no image (owner, 2026-11-20 preview amendment) | owner, 2026-12-09 | - |
| D29 | work/list | default, default-rm, filter-live, filter-live-rm, filter-qa, filter-qa-rm, filter-dev, filter-dev-rm | 1440 | light, dark | `rows-omitted` | `ol > li` where `sample` is true | `absent` | sample projects never ship (PRV epic, Copy; D3 already removes their marker); the site lists the four real projects. The six: Clinic Booking, Web App QA Retainer, Shop Inventory, Field Companion, Ops Reporting, Launch Site | owner, 2026-12-08 | - |
| D30 | home/work | default, default-rm | 1440, 390 | light, dark | `rows-omitted` | `ul > li` where `sample` is true | `absent` | same as D29 | owner, 2026-12-08 | - |
| D31 | work/list | default, default-rm | 1440, 390 | light, dark | `copy` | `10 projects` | `4 projects` | the count follows the rows the site ships | owner, 2026-12-07 | - |
| D32 | work/list | filter-live, filter-live-rm | 1440, 390 | light, dark | `copy` | `4 of 10 projects` | `1 of 4 projects` | same | owner, 2026-12-07 | - |
| D33 | work/list | filter-qa, filter-qa-rm | 1440, 390 | light, dark | `copy` | `3 of 10 projects` | `2 of 4 projects` | same | owner, 2026-12-07 | - |
| D34 | work/list | filter-dev, filter-dev-rm | 1440, 390 | light, dark | `copy` | `2 of 10 projects` | `1 of 4 projects` | same | owner, 2026-12-07 | - |
| D35 | work/list | default, default-rm, filter-live, filter-live-rm, filter-qa, filter-qa-rm, filter-dev, filter-dev-rm | 390 | light, dark | `rows-omitted` | `ul > li` where `sample` is true | `absent` | same as D29 | owner, 2026-12-08 | - |
| D36 | blog-life/list | default | 1440, 390 | light, dark | `pointer` | `title only` | `full entry` | owner request, 2026-12-15: "In our blog posts, clicking the image doesn't do anything. I should be able to go to the blog post when I click it" (STU-907); the title link stretches over the whole entry | owner, 2026-12-15 | - |
| STU908-1 | home/people, about/people | default, default-rm | 1440 | light, dark | `key control:3 y` | `613` | `663` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-2 | home/people, about/people | default, default-rm | 1440 | light, dark | `key control:4 y` | `613` | `663` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-3 | home/people, about/people | default, default-rm | 1440 | light, dark | `key control:5 y` | `673` | `723` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-4 | home/people, about/people | default, default-rm | 1440 | light, dark | `key control:6 y` | `673` | `723` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-5 | home/people, about/people | default, default-rm | 1440 | light, dark | `key text:4 y` | `673` | `723` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-6 | home/people, about/people | default, default-rm | 1440 | light, dark | `gap control:9 to control:3` | `-17` | `33` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-7 | home/people, about/people | default, default-rm | 1440 | light, dark | `gap control:4 to control:10` | `6` | `-44` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-8 | home/people, about/people | default, default-rm | 1440 | light, dark | `gap control:11 to control:5` | `-34` | `16` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
| STU908-9 | home/people, about/people | default, default-rm | 1440 | light, dark | `gap control:6 to control:12` | `26` | `-24` | STU-908 lines the two panels' buttons and links up along the bottom, so the shorter panel's rows sit lower than the boards draw them (owner, 2026-12-15: "For the two of us, can we make it symmetric also? I hate the the buttons and the links are not aligned") | owner, 2026-12-15 | - |
