# Content input/output

Use the adapters in `@openworks/domain` to capture sources, transform
their text and prepare an export in memory. For adding reading to the
app, see [Intake](/docs/intake/). For saved project revisions, see
[Content integrity](/docs/content-integrity/).

## Try it locally

After installing dependencies, run this from the checkout root.

```bash
node --import tsx --input-type=module <<'JS'
import { paperInput, textProcessor, feedOutput } from "@openworks/domain";

const input = paperInput.capture({
  id: "reading-1",
  reference: "paper-1",
  text: "  Supplied source text  ",
});
const trimmed = textProcessor("local", "trim", item => item.text.trim()).process(input);
const plan = feedOutput("My reading").prepare(trimmed);
console.log(plan.items[0]);
JS
```

Look for `Supplied source text` in `content_text`. The original spaces
remain in `source.text` and `processing` records the trim operation.

## Capture sources

Use `contentInput.capture` with an array of records. Each needs a unique,
nonblank `id` and a `source`. The optional `title` defaults to the ID.
The source's `kind` determines the other fields.

| Kind         | Required field  | Optional source text |
| ------------ | --------------- | -------------------- |
| `text`       | Nonblank `text` | Already supplied     |
| `link`       | `url`           | `text`               |
| `paper`      | `reference`     | `text`               |
| `screenshot` | `imageRef`      | `extractedText`      |

For a single paper or screenshot, `paperInput.capture` and
`screenshotInput.capture` accept the fields directly, without the
`source` wrapper. Fetch text or run OCR separately. With no nonblank
source text the record is `reference-only`. Otherwise it is
`text-available`, even if a later transform empties the working text.

The intake worker also counts sources and references for ordinary reading
prompts. It builds the prompt first, then adds the counts. Each attached
image counts separately. Pull request fixes and runs that only refresh a
short summary or scores skip this step.

## Process the list

The adapters copy and freeze the ordered `ContentList`, including source
records and processing history. They validate the list again before
processing and export. If you get `duplicate content id`, assign distinct
IDs before combining inputs.

Give `textProcessor` a name, an operation and a synchronous function
that returns a string. It skips reference-only items and preserves the
original source. If you get `processing result must be a string`, check
for an async callback. Do asynchronous work outside the transform.

## Prepare an export

- `feedOutput(title).prepare(list)` returns ordered items with
  `content_text`, source, completeness and processing history.
- `notionOutput(pageId).prepare(list)` returns the page ID and contents.

Both return data for your code to review, format and send. Check which
source fields you want to share before publishing. The app's
[Feed](/docs/feed/) reads the queue directly. To write to Notion from the
app, [review a suggested edit](/docs/intake/#suggested-notion-edits) or use
a [workflow](/docs/workflows/#read-from-and-write-to-your-tools).

To measure the local capture, trim and export steps, run
`pnpm benchmark:content`. Check `invariant_checks` in the JSON results
for 1, 100 and 1,000 synthetic records.
