# Homepage redesign

On 2026-12-21, the owner chose dark scenes and light reading sections.

The homepage puts workflows first, brings back the agent cursors and uses full-screen scroll transitions to lead into the interactive demo.

## Section tones

Each top-level section sets its tone with `data-tone`. The hero, workflow and demo use `data-tone="scene"` and are always dark. All remaining sections use `data-tone="read"` and inherit the light background from the page, as does the footer.

The fixed glass nav follows the tone of the section under it. An IntersectionObserver watches the top 64px of the viewport. The homepage passes `home` to `SiteNav` to omit the theme toggle. Its `theme-color` stays `#0b0b0c` to match the hero. Docs pages keep their toggle, saved `ow-theme` preference and theme colour.

“What it does” rises over the last 40px of the dark demo as a light sheet. It uses `position: relative`, `z-index: 2`, `margin-top: -40px`, `background: var(--bg)`, `border-radius: 36px 36px 0 0` and `box-shadow: 0 -24px 60px rgba(0, 0, 0, 0.28)`. The other sections meet directly.

## Palette

Rust is gone. The accent is the ink, which is what Quire did (its `--color-rust` is `#2b2926` light and `#f5f5f5` dark).

Light tokens (Quire's current values):

- surfaces: `--bg #faf8f4`, `--bg-sub #f7f4ef`
- ink: `--ink #1a1714`, `--ink-2 #4a4540`, `--ink-3 #655f56`, `--ink-4 #736d63`
- lines and accent: `--line #d5cfc5`, `--accent #2b2926`, `--accent-dim rgba(26,23,20,0.06)`

Dark tokens (cinematic, near black, white ink):

- surfaces: `--bg #0b0b0c`, `--bg-sub #151517`
- ink: `--ink #f5f5f5`, `--ink-2 #dcdcdc`, `--ink-3 #b4b4b4`, `--ink-4 #9a9a9a`
- lines and accent: `--line #2c2c2e`, `--accent #f5f5f5`, `--accent-dim rgba(245,245,245,0.08)`

Agent hues are the only colour on the page. They mark identity: cursors, provider chips, node glows.

| agent       | light     | dark      |
| ----------- | --------- | --------- |
| codex       | `#3d5a80` | `#7fa3d6` |
| claude      | `#b8892c` | `#e0b45c` |
| antigravity | `#5a7a5a` | `#86b386` |

The nav mark's three blades become ink shades:

- light: `--ink`, `--ink-2` and `--ink-3`
- dark: `#f5f5f5`, `#c8c8c8` and `#9a9a9a`

The favicon is unchanged.

The app shows through the demo iframe, so it takes Quire's tokens too. These go in `browser/src/index.css`. Keep the token names, because about 200 classes use them.

| token                | `@theme` (light)         | `html.dark`                |
| -------------------- | ------------------------ | -------------------------- |
| `--color-rust`       | `#2b2926`                | `#f5f5f5`                  |
| `--color-rust-deep`  | `#1a1714`                | `#ffffff`                  |
| `--color-rust-dim`   | `rgba(26, 23, 20, 0.06)` | `rgba(232, 226, 216, 0.1)` |
| `--color-ink`        |                          | `#f5f5f5`                  |
| `--color-ink-2`      |                          | `#dcdcdc`                  |
| `--color-ink-3`      |                          | `#b4b4b4`                  |
| `--color-ink-4`      |                          | `#9a9a9a`                  |
| `--color-rule`       |                          | `#3a3a3a`                  |
| `--color-rule-light` |                          | `#2c2c2c`                  |
| `--color-accept`     |                          | `#5cc48a`                  |
| `--color-decline`    |                          | `#f0705f`                  |

Blank cells keep their current values.

## Page, top to bottom

### 1. Hero (`#top`, scene, `min-height: 100svh`)

Centred.

- **Eyebrow:** a pill reading "New · Workflows: agents that hand work to each other", linking to `#workflows`.
- **Headline:** the current one, in Instrument Serif at `clamp(3.5rem, 8vw, 7.5rem)` with leading 0.95.
- **Lede:** the current text, `max-width: 40rem`, in `--ink-2`.
- **Claims:** the four claims as a single mono line joined with " · ".
- **Buttons:**
  - Deploy to Vercel: primary, solid `--accent` with `--bg` text.
  - Run it locally and Source: ghost buttons.
  - The Apache-2.0 note sits beside them.
- **Background:**
  - three slow-drifting radial glows at 12% opacity, one per agent hue
  - a faint dot grid.
- **Scroll cue:** a mono "Scroll" with a 1px line, fading out once scrolling starts.

As the hero scrolls away (progress p over its own height):

- the content scales from 1 to 0.92;
- it lifts by 8vh;
- it fades to 0.

### 2. Workflow scene (`#workflows`, scene, `height: 600vh`, sticky 100svh stage)

This is the emphasis.

**Layout at 1000px and wider with motion enabled**

The workflow stage uses the same `.wrap` container as the nav. The caption takes the left 36% and starts in line with the brand. The graph scales proportionally to fill the remaining column up to the GitHub icon's right edge. Its cards and edges share the same coordinate system.

The six-dot progress rail sits in the left gutter. Each dot links to its step and has the node id as its accessible name. The labels are also visible at widths above 1360px.

**The graph:**

- It draws `paperReview` from `browser/demo/workflow.ts` at build time, as today. Keep the two-row fold:
  - top row: in, draft, review;
  - bottom row: out, notion, verdict;
  - plus the revise bypass.
- Nodes become 16px-radius cards with:
  - the kind in mono;
  - the id and summary;
  - provider chips with agent-hue dots.
- Inactive nodes sit at 28% opacity. The active node is full opacity, with a 0 0 40px glow in its agent's hue.

**Steps.** The step is `floor(p × 6)`, clamped to 0 to 5, and it changes with a 300ms crossfade. On every step change, a small glowing dot travels the incoming edge in 700ms.

| #   | node    | title                                  | body                                                                                                                                                             |
| --- | ------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01  | in      | A workflow is a graph you can read     | Each box is a step and each arrow a handoff. This one turns a paper into a question worth asking on a first read.                                                |
| 02  | draft   | Each step names its providers          | The draft step tries codex, then claude, through the CLIs you are already signed in to. If the first is out of quota, the next one takes the step.               |
| 03  | review  | A room puts several agents on one step | Two codex agents argue over the draft in a room. The claude lead posts FINAL when it has a verdict, and the step ends there.                                     |
| 04  | verdict | A branch reads the verdict             | accept goes on to Notion. revise skips it and returns the feedback.                                                                                              |
| 05  | notion  | Sources and sinks are connectors       | Notion and Obsidian pages are read in and written out. An accepted question is appended to a reading list.                                                       |
| 06  | out     | Attach it wherever events happen       | A subscription can run a workflow in place of a single agent. Subscribe this one to summarized papers and every new paper gets a question without anyone asking. |

Step 06 adds two controls:

- "Open it in the demo", which links to `#demo` and scrolls to the interactive window with the paper-review workflow selected;
- a copy button for `npm i @openworks/workflow`.

**Scene cursors.** These belong to the scene, separate from the page cursors. They are pointers in agent hues, labelled with the provider name, and they glide with a 600ms transform transition to the active node:

| step      | cursors                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 02        | one codex, with a "drafting…" note                                                                                                       |
| 03        | two codex and one "claude · lead" around the review node; notes appear in turn ("too broad", "narrow it to the method", "FINAL: accept") |
| 04        | claude on the verdict node                                                                                                               |
| 05 and 06 | none                                                                                                                                     |

**Interactivity:**

- Hovering or focusing a node shows an inspector card next to it. The card holds that node's JSON from the document, pretty-printed: kind, id, and providers, participants, cases, or connector with its operation.
- Clicking a node scrolls to its step.

### 3. Demo scene (`#demo`, scene, `height: 260vh`, sticky 100svh stage)

The iframe stays at `100vw × 100svh` throughout the reveal. Its container scales about its centre so the whole app, including the sidebar, is visible from the start. For scene progress p, the cubic ease-out is `e = 1 − (1 − min(p / 0.55, 1))³`. The scale is `s = 0.72 + 0.28 × e` and the CSS corner radius is `22px × (1 − e) / s`. The visible radius starts at 22px and reaches zero at p = 0.55, when the window fills the screen.

- A heading, "The real interface, on invented data.", sits above the window and fades out as it opens.
- From p = 0.55 the iframe takes pointer events, and a small "Click into it" hint shows at the bottom.
- The faux title bar rides on the top edge of the scaled window. When it reaches the fixed nav it stays just below it. The embedded app reserves space for both bars so the top controls remain visible.

About one screen before the scene arrives, the page loads `/demo/?tab=workflows&workflow=paper-review&theme=dark` in the iframe. The slug comes from `paperReview.id`, the same document used for the stage and the demo fixtures.

`browser/demo/main.tsx` applies the dark class before render. On first render `WorkflowsView` reads the `workflow` query parameter as the initial slug so the six-node graph opens immediately. An empty or absent parameter leaves the choice to the visitor. Later user selections take precedence. The embedded demo canvas has a 448px minimum height so the graph fits at the editor's minimum zoom.

### 4 to 8. Read sections

These are `#what`, `#why`, `#no-subscription`, `#setup` and `#faq`. The copy is unchanged.

**What it does:**

- the eight cells in a 4 × 2 grid at 1000px and wider;
- each cell gets a 20px line icon (inline SVG);
- on hover a cell lifts by 2px and its border turns ink;
- the Workflows cell carries a "New" tag and links to `#workflows`.

**Why and No hosted tier:**

- two columns at 1000px and wider;
- the section title is sticky on the left, in serif at 3rem;
- the prose runs on the right at 40rem;
- the bold lead sentences become serif at 1.6rem.

**Setup:**

- "Hosted, in one click" and "On your own machine" become two cards side by side;
- the existing text is split between them.

**FAQ:** the same `details` elements, restyled.

**Reveal:** paragraphs, cells and cards marked `data-reveal` rise 16px and fade in once, as they enter.

### Page cursors

Restore `site/src/components/AgentCursors.astro` from `f179c0d^`, with these changes:

- The hues are the agent tokens.
- The cursors work only in the hero and the read sections, and hide while the workflow or demo scene fills the screen.
- In the hero the agents target only the eyebrow pill, headline, lede and claims line. In the read sections they target h2 headings, cell titles and FAQ summaries. Buttons and button rows are excluded.
- The page measures the client rectangles of every visible link and `.btn`. If a name tag, a “following you” note or a floating remark would overlap one, it moves above the pointer and the link. The check includes the remark's full upward drift.
- **New: they notice the visitor.** When the visitor's pointer comes within 90px of an agent, that one agent follows the pointer at a 28px offset for up to 3s, the way a collaborator follows you in a shared document. It shows the note "following you", then goes back to work. Only one agent follows at a time, with an 8s cooldown.
- The guards stay as they were: a fine pointer, no reduced motion, and a viewport of at least 1000px.

## Scroll engine

One small module, `site/src/scripts/scenes.ts`, with no dependencies:

- It reads geometry once per animation frame on a passive scroll listener.
- For each `[data-scene]` it writes `--p`, a progress from 0 to 1 over (section height minus viewport height).
- For the workflow scene it also sets `data-step`.
- An IntersectionObserver adds `.in` to `[data-reveal]` elements once.

The unit tests cover four pure helpers in `site/src/scripts/scene-math.ts`.

- `progress(scrollY, top, height, viewport)` calculates scene progress.
- `stepFor(p, count)` selects the active workflow step.
- `demoReveal(p, height)` calculates the window scale, corner radius and title bar offset.
- `noteTop(box, pointerY, links)` positions cursor labels and remarks.

The scenes animate transforms and opacity. The demo also adjusts its corner radius and the space above the app as the window meets the nav.

## Smaller screens, touch and reduced motion

Below 1000px, on a coarse pointer, or with `prefers-reduced-motion: reduce`:

- There are no sticky stages and no cursors.
- The workflow scene is the fully lit graph, scrollable sideways as today, followed by the six steps as a list.
- The demo is a static full-width window at 70svh, interactive as soon as it loads. The hint sits below the window, clear of the overlapping sheet.
- The hero does not scale away.
- Reveals show at once.

All six step captions are in the DOM, in order, at every size. Inactive ones are hidden with opacity, not removed, so a screen reader reads the whole sequence.

## Files

- **Rewritten:**
  - `site/src/pages/index.astro`
  - `site/src/styles/site.css`: tokens and the homepage rules; docs rules keep working on the new tokens
- **Edited:**
  - `site/src/components/SiteNav.astro` links to Workflows, follows section tones and omits the theme toggle on the homepage.
  - `site/src/layouts/Base.astro` sets the homepage `theme-color` to match the dark hero and applies the saved theme on other pages.
- **New:**
  - `site/src/components/AgentCursors.astro`
  - `site/src/components/WorkflowScene.astro`
  - `site/src/scripts/scenes.ts`
  - `site/src/scripts/scene-math.ts`
- **App and demo:**
  - `browser/src/index.css`: the accent and dark ink tokens only
  - `browser/src/views/WorkflowsView.tsx` reads the initial workflow slug
  - `browser/demo/index.html` reserves space for the window controls and the graph
  - `browser/demo/main.tsx`: `?theme=dark`
- **Tests** cover scene progress, step selection, demo scaling and cursor placement in `site/test/scene-math.test.ts`. The URL selection test lives in `browser/test/workflowsView.test.tsx`. `browser/test/themeContrast.test.ts` checks contrast on both sets of surfaces and verifies the shared inks and accent.

## Out of scope

- docs page layouts beyond the shared tokens;
- copy changes outside the eyebrow and the six workflow steps;
- the favicon and the og image.
