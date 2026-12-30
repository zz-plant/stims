# Flash ratings feed

Stims measures MilkDrop presets for photosensitive flashing and publishes the
results as one JSON file that any player can read:

```text
https://toil.fyi/milkdrop-presets/flash-ratings.json
```

A projectM, Kodi or Butterchurn-based player can use it to warn before a
preset that flashes, or to leave it out of shuffle. The file is free to use,
needs no key, and allows cross-origin reads, so a web player can fetch it
directly.

## What a rating means

Each listed preset was rendered by Stims' engine and tested against the
size, darkness and area rules of WCAG 2.3.1 (more than three general or red
flashes in any one second, over a quarter of a 10-degree visual field), using
the same `flash-guard` classifier Stims uses for its own Reduce flashing
setting. Every reversal counts as a flash, so the rates read about
twice as high as WCAG's.
[Sensory accessibility](./SENSORY_ACCESSIBILITY.md#flash-safety-specification)
has the full specification and how the audit was built.

| `rating` | `label` | Meaning |
| --- | --- | --- |
| `high` | Frequent flashing | More than three reversals a second on the general or red channel. `overWcagLimit` is `true`. A peak of 4 to 6 is within WCAG's own limit. |
| `medium` | Some flashing | 2 to 3 flashes a second: at the limit or close under it. |
| `low` | Occasional flashing | Some flashing, under 2 a second. |
| `none` | No flashing measured | Measured, and no flash found. |

Read these limits before relying on the feed:

- **Absent means unknown.** Only measured presets are listed. A preset that
  is not in the feed has not been checked, and a player must not treat it as
  calm. 2,624 of the 2,655 presets Stims offers are rated; the other 31
  stay blank under the test signal (`coverage` in the file has the current
  counts).
- **No rating means safe.** A rating flags content for review. It is not a
  medical determination, and `none` does not promise that a preset is safe
  for any person.
- **The ratings describe Stims' render.** For most presets that render has
  not been certified against MilkDrop's, and another player's render of the
  same preset can differ, more or less flashy.
- **WebGL, and mostly WebGPU.** Every preset was measured on WebGL, or on
  WebGPU where WebGL showed nothing. The ones under the limit were also
  measured on WebGPU, which Chrome uses, and the rating is the worse of the two.
  191 of them were blank on WebGPU at the time. Those that have drawn there since
  were screened again in software; the rest carry the WebGL reading alone.
- **One page size.** Every reading is from a 960x540 page. Some presets flash
  in a smaller one and not at this size.
- **Synthetic audio, not music.** Every rating used the engine's synthetic
  signal on a fixed clock. Music with sharper transients can make a preset
  flash more than its rating says.
- **A rating dates.** It describes how Stims drew the preset on its
  `measuredAt` date. All current ones are from 2026-12-24 to 2026-12-30, drawn
  by a software renderer on WebGL or by an M1 Max on WebGPU,
  apart from a few by a software renderer on WebGPU. Copies of the feed from before then are wrong for some presets:
  the audit was reading a blur buffer and rated several that flash as `none`.

## Format

The file is UTF-8 JSON. Top level:

| Field | Type | Meaning |
| --- | --- | --- |
| `format` | `"stims-flash-ratings"` | Identifies the file. |
| `formatVersion` | `1` | Bumped only for a change that breaks readers. New optional fields can appear without a bump. |
| `formatDoc` | string | A link to this page. |
| `publisher` | string | `https://toil.fyi`. |
| `updated` | ISO 8601 | The newest measurement in the feed. |
| `absentMeans` | `"unknown"` | What a missing preset means. |
| `coverage` | object | `catalogPresets`, `rated`, and `byRating` counts. |
| `method` | string | How the presets were measured, in a sentence. |
| `caveats` | string[] | The limits above, to show to people if you surface ratings. |
| `presets` | entry[] | One entry per rated preset, riskiest first. |

Each entry in `presets`:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Stims' preset id. `https://toil.fyi/?preset=<id>` plays it. |
| `name` | string | The preset's name as Stims shows it. |
| `matchKey` | string | `name` normalized for matching; see below. |
| `source` | string | Where Stims got the preset: `butterchurn-presets`, `projectm-cream-of-the-crop` or `stims-bundled`. |
| `contentSha256` | string | SHA-256 of the rated `.milk` file after normalization; see below. |
| `file` | URL | The exact `.milk` source that was rated. |
| `rating` | string | `high`, `medium`, `low` or `none`. Never `unknown`: unknown presets are left out. |
| `label` | string | A short, non-clinical label for `rating`. |
| `overWcagLimit` | boolean | `true` when `rating` is `high`. Named for WCAG's three a second, but counted more strictly (see [What a rating means](#what-a-rating-means)). |
| `peakFlashesPerSecond` | number | Most flashes in any one-second window: the worse of the general and red counts, and the worse of the 60 and 30 fps runs. |
| `maxLuminanceDelta` | number, optional | Relative-luminance swing of the strongest flash (0 to 1). Missing on older measurements. |
| `meanLuminance` | number | Average relative luminance of the capture (0 to 1). |
| `measuredAt` | ISO 8601 | When the audit ran. |

## Matching your presets

Players name and store presets differently, so the feed gives two keys.
Try the content hash first, then the name.

**Content hash.** `contentSha256` is the SHA-256, as lowercase hex, of the
file's text after this normalization:

1. Turn `\r\n` and `\r` into `\n`.
2. Trim spaces and tabs from both ends of every line.
3. Drop empty lines, and any line that starts with `fRating=` (any case).
   Packs re-rate presets without changing them, which would otherwise break
   the hash.
4. Join the remaining lines with `\n`, with no newline at the end, and hash
   the UTF-8 bytes.

A match means you have the same preset Stims rated. It works for presets
whose `source` is `projectm-cream-of-the-crop` or
`stims-bundled`, which Stims serves as `.milk` files from those packs. It
does not work for `butterchurn-presets`: Stims rebuilt those `.milk` files
from Butterchurn's JSON, so their text differs from the original files.

**Name.** `matchKey` is the preset name with any folder and a trailing
`.milk` removed, Unicode NFKC normalization applied, lowercased, and runs of
whitespace collapsed to one space. Leading `_`, `$$$` or `!` stay, because
packs use them to tell presets apart. For `butterchurn-presets` entries the
name is Butterchurn's own preset key, which is also the original file name,
so name matching is exact there. For other sources the name is Stims'
display title and can differ from the pack's file name, so prefer the hash.

A name match on a different file is a weaker claim than a hash match: two
packs can ship different presets under the same name. A player that wants to
be careful can treat a name-only match on a `high` preset as a warning rather
than a skip.

## Examples

### A Butterchurn web player

```js
const FEED_URL = 'https://toil.fyi/milkdrop-presets/flash-ratings.json';

/** Same normalization as the feed's matchKey. */
function matchKey(name) {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base
    .replace(/\.milk$/i, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

async function loadFlashRatings() {
  const feed = await (await fetch(FEED_URL)).json();
  if (feed.format !== 'stims-flash-ratings' || feed.formatVersion !== 1) {
    throw new Error('Unsupported flash ratings feed');
  }
  return new Map(feed.presets.map((entry) => [entry.matchKey, entry]));
}

// `presets` is butterchurnPresets.getPresets(): { [name]: preset }.
async function shuffleList(presets, { reduceFlashing }) {
  const ratings = await loadFlashRatings();
  return Object.keys(presets)
    .map((name) => ({ name, rating: ratings.get(matchKey(name)) }))
    .filter(({ rating }) => !(reduceFlashing && rating?.overWcagLimit))
    .map(({ name, rating }) => ({
      name,
      // Show the label before a flashing preset plays. No entry means
      // unknown, so say so rather than showing nothing.
      warning: rating ? rating.label : 'Flashing not measured',
    }));
}
```

### A projectM or Kodi preset folder

projectM and Kodi's projectM visualization play every preset in a folder.
This script, with only the Python standard library, lists the presets the
feed rates over the limit and can move them to a separate folder, keeping
their subfolders and never overwriting a file, so the player skips them:

```python
#!/usr/bin/env python3
"""List (and optionally set aside) presets the Stims feed rates as flashing.

usage: flash_ratings.py PRESET_DIR [--move-to DIR]
"""
import hashlib, json, pathlib, shutil, sys, unicodedata, urllib.request, re

FEED_URL = "https://toil.fyi/milkdrop-presets/flash-ratings.json"

def fingerprint(text):
    lines = (l.strip() for l in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"))
    kept = [l for l in lines if l and not re.match(r"frating\s*=", l, re.I)]
    return hashlib.sha256("\n".join(kept).encode("utf-8")).hexdigest()

def match_key(path):
    name = re.sub(r"\.milk$", "", path.name, flags=re.I)
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", name).lower()).strip()

def main():
    folder = pathlib.Path(sys.argv[1])
    move_to = pathlib.Path(sys.argv[sys.argv.index("--move-to") + 1]) if "--move-to" in sys.argv else None
    with urllib.request.urlopen(FEED_URL) as response:
        feed = json.load(response)
    if feed.get("format") != "stims-flash-ratings" or feed.get("formatVersion") != 1:
        sys.exit("Unsupported flash ratings feed")
    by_hash = {p["contentSha256"]: p for p in feed["presets"]}
    by_name = {p["matchKey"]: p for p in feed["presets"]}
    for path in sorted(folder.rglob("*.milk")):
        text = path.read_text(encoding="utf-8", errors="replace")
        entry, how = by_hash.get(fingerprint(text)), "content"
        if entry is None:
            entry, how = by_name.get(match_key(path)), "name"
        if entry and entry["overWcagLimit"]:
            print(f"{entry['label']} ({entry['peakFlashesPerSecond']}/s, matched by {how}): {path}")
            if move_to:
                # Keep the folder layout so two presets with one name don't collide.
                target = move_to / path.relative_to(folder)
                if target.exists():
                    print(f"  not moved, {target} already exists")
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(path), target)

if __name__ == "__main__":
    main()
```

Presets the script does not print are not thereby calm: a pack can hold
presets that are not in the feed.

## Keeping the feed current

The feed is generated from `public/milkdrop-presets/catalog.json`, so it
changes only when new audit results are merged:

```bash
bun run lab:flash-audit -- --ids=a,b,c --beat-pulse --out=audit-60.json
bun run lab:flash-audit -- --ids=a,b,c --beat-pulse --fps=30 --out=audit-30.json
bun run catalog:merge-flash -- --in=audit-60.json --in=audit-30.json
bun run generate:flash-ratings
bun run catalog:score
bun run generate:starter-catalog
```

`tests/unit/flash-ratings-feed.test.ts` fails if the committed feed falls
behind the catalog, and `bun run generate:flash-ratings --check` reports the
same without writing. Changing a field's meaning or removing a field needs a
new `formatVersion`; adding an optional field does not.
