# Field reports

Field reports tell us how Stims runs on the devices people actually use: how
smooth the picture was, how much memory it took, and how often the flash guard
had to step in. They are **off unless you turn them on**, in Settings > Visuals
and display > Field reports > Share field reports. Turning the switch off stops
them at once and forgets the choice.

## What one report holds

When reports are on, Stims sends one report after each preset you watch for at
least five seconds, and at most 30 in one visit. Settings shows the last report
it sent, word for word.

| Field                     | What it is                                                                       |
| ------------------------- | -------------------------------------------------------------------------------- |
| `fps`, `fpsP50`, `fpsP5`  | Average, median and slowest-5% frame rate while the preset was on screen         |
| `heapMb`                  | JavaScript memory in use, in MB. Chromium browsers only                          |
| `gpuTextures`             | How many textures the renderer holds                                             |
| `deviceMemoryGb`          | The rounded memory figure the browser reports, in GB. Chromium only              |
| `flashes`, `dimmedMs`     | Flashes the flash guard counted, and how long it held the picture down           |
| `gpuClass`                | GPU maker and tier, such as `apple`, `intel-mid` or `adreno-low`. Never the name |
| `build`                   | The deployed commit, so a fix can be compared before and after                   |
| `viewIndex`               | How many presets this page load has shown, so memory growth over a visit shows   |
| `presetId`, `renderer`    | Which bundled preset, and WebGL or WebGPU                                        |
| device and screen context | Phone, tablet or desktop; OS family and browser engine; orientation; audio kind  |
| flash guard state         | Whether the guard was on, and where it read pixels                               |

"Audio kind" is only microphone, file, demo or none. No sound is ever recorded
or sent.

## What a report never holds

- No audio, no pictures of the screen and no text you typed.
- No account, cookie, session id or visitor id. Two reports from the same
  person can't be joined, except by `viewIndex` counting up within one page
  load.
- No IP address and no country. The endpoint stores neither for a field report,
  and drops any error text.
- No GPU model name, screen size or other fine detail a browser fingerprint
  is built from.

Cloudflare, which serves toil.fyi, keeps its own short request logs for every
page and request, field reports included, as it does for any visit.

## Where it goes

Reports go to the same `/api/telemetry` endpoint and Cloudflare Workers
Analytics Engine dataset (`stims_telemetry`) as Stims' existing anonymous
performance beacons. No new service, database or key is involved. Analytics
Engine keeps rows for three months.

Columns, for anyone writing a query: field reports are rows with
`blob1 = 'field-report'`. `blob20` is the GPU class, and `double12` to
`double20` are `fpsP5`, `fpsP50`, `heapMb`, `gpuTextures`, `deviceMemoryGb`,
`flashes`, `dimmedMs`, `build` and `viewIndex`. The endpoint stores 0 for a
reading out of range and blank for a GPU class it doesn't know. Code:
`src/js/core/services/field-reports.ts` sends them and `functions/api/telemetry.ts`
stores them.

## Reading them

```sh
bun run telemetry:report --field --days=7
```

This prints field reports by build, by device and GPU class, memory by presets
watched in one visit, the slowest presets on real devices, and the presets
that flashed through the guard. It needs `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` with Account Analytics read, or a `wrangler login`
session, as the ordinary report does.

Memory that keeps climbing with each preset watched points to a leak. Memory
that levels off is a cache doing its job.
