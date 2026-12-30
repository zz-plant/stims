# MCP Server Guide

Stims has two MCP servers:

- **Hosted:** `https://toil.fyi/mcp`. Streamable HTTP, no sign-in. It serves the tools marked "Hosted" below: documentation, the preset catalog, and [playing on a screen](#playing-on-somebodys-screen-hosted) whose owner gave the AI a code. Handler: `scripts/mcp-http.ts`, mounted on the site Worker by `functions/mcp.ts`, so it deploys with the site.
- **Local, full:** `bun run mcp` (`scripts/mcp-server.ts`, stdio). Every tool, including the headless browser session and automation tools.

## Tool Categories

For end-user flows, see the [user guide](./USER_GUIDE.md). The [docs index](./README.md) distinguishes current references from plans and historical evidence. Use [Testing](./TESTING.md) when choosing a quality-gate profile.

### Documentation & Commands (Hosted + Stdio)

| Tool                      | Input                                        | Output                                                        |
| ------------------------- | -------------------------------------------- | ------------------------------------------------------------- |
| `list_docs`               | none                                         | Quick-start, runtime, and repo layout pointers from README.md |
| `read_doc_section`        | `file` (enum), optional `heading`            | Markdown file or section content                              |
| `search_docs`             | `query`, optional `file`, optional `limit`   | Matching sections with excerpts                               |
| `dev_commands`            | optional `scope` (setup/dev/build/test/lint) | Relevant commands from README.md                              |
| `list_agent_capabilities` | optional `kind` (`skill`)                    | Available agent skills                                        |
| `read_agent_capability`   | `kind` (`skill`), `name`                     | Full skill instructions                                       |

The repo's former workflow files were folded into the skills in October 2026. Both tools still accept `kind: "workflow"` and answer it with a pointer to the skill that replaced each workflow.

### Preset Catalog (Hosted + Stdio)

All tools fetch the live catalog from `https://toil.fyi/milkdrop-presets/catalog.json` — no local server needed.

| Tool                         | Input                             | Output                                                                                                                                                                                                              |
| ---------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_presets`               | optional `filter`, `limit` (1-50) | Preset summaries (id, title, author, tags, fidelity, certification)                                                                                                                                                 |
| `search_presets`             | `query`, optional `limit`         | Presets matching the words in their title, author, tags, color or motion, with a short look and whether an AI may put them on a screen (`playsOnScreen`)                                                                                                                                                             |
| `get_preset_info`            | `presetId`                        | Full preset metadata (file path, tags, certification, supports)                                                                                                                                                     |
| `describe_preset`            | `presetId`                        | Human-readable description — style, collections, fidelity, launch URL                                                                                                                                               |
| `open_preset_url`            | `presetId`, optional `baseUrl`    | URL to load the preset in agent mode                                                                                                                                                                                |
| `get_audio_reactivity_guide` | optional `presetId`               | How presets read `bass`/`mid`/`treb`, `_att` and `vol`, and the `lab:dataflow` / `lab:reactivity` commands that check a preset. With `presetId`: that preset's audio reach and measured reactivity from the catalog |

### Playing on somebody's screen (Hosted)

A person opens Stims, presses **Let your AI play here** and gets a code. They give the code to their AI, and the AI performs in that tab: a whole show planned ahead, or one thing at a time.

| Tool | Input | What it does |
| --- | --- | --- |
| `screen_connect` | `code` | Uses the code up and returns the `screen` key the other tools need, with what is on the page and how to perform |
| `screen_show` | `screen`, `show`, optional `when` (`now`/`after`) | Performs a [planned show](#a-planned-show) of up to 20 minutes, without the AI answering in between |
| `screen_say` | `screen`, `text`, optional `style` (`line`/`title`) and `seconds` | Shows words over the picture |
| `screen_play_music` | `screen`, `tempo`, `parts` (up to 8, each an `instrument` and a `pattern`, optional `volume`, `brightness`, `reverb`) | Plays music written as notes and steps. Replaces the last piece at the next bar |
| `screen_change_preset` | `screen`, `presetId` | Changes the picture. Only catalog presets measured as calm |
| `screen_glide` | `screen`, `to` (control → value), optional `seconds` and `sway` | Moves zoom, spin, warp, drift, trails, center, wave color and tint, together, over 1 to 60 seconds |
| `screen_scene` | `screen`, `do` (`save`/`recall`), `name`, optional `seconds` | Keeps or brings back a moment, for this connection only |
| `screen_check` | `screen` | What is on the page now, how loud the music measures, how far a show is and what the people watching answered |
| `screen_stop` | `screen`, `what` (`music`/`movement`/`everything`) | Fades the music, lets the controls settle back, or both |

#### A planned show

An AI in a chat acts only when somebody writes to it, and its answers are far slower than a beat. So `screen_show` takes the whole evening at once, and the tab performs it.

- **Parts** are the same as in `screen_play_music`, each with a name.
- **Sections** follow one another, each a number of bars long. A section says which parts play, and optionally a tempo, a filter or volume sweep, how it leads into the next one (`fill`, `rise`, `break`), a preset, a movement and words.
- **Words** come up on a bar: a title, a line, or a countdown on the beat. They stay up long enough to be read, or the show is sent back.
- **Questions** put two to four buttons on the stage, and `go_to` names the section each answer leads to. The tab follows the answer itself. Nobody pressing means the first one.
- **No parts** means the person's own music or microphone stays on, and the show is pictures, movement and words. The AI is told that some sound of theirs is playing and nothing else about it.

The format and its limits are in [`show.ts`](../src/js/core/stage-link/show.ts) and [`words.ts`](../src/js/core/stage-link/words.ts). [`show-runner.ts`](../src/js/frontend/stage-link/show-runner.ts) performs it on the audio clock. A show is checked whole before it starts, so a mistake in the last section is found before the first note.

**How it travels.** The site Worker hands each call to the `stims-sync` Worker over a private service binding (`STAGE_LINK`). A `StageLink` Durable Object there ([`scripts/stage-link-room.ts`](../scripts/stage-link-room.ts)) holds one link and the tab's WebSocket. The tab ([`src/js/frontend/stage-link/`](../src/js/frontend/stage-link/session.ts)) carries the command out and answers with what happened, and that answer is the tool's reply. Message shapes and limits are in [`src/js/core/stage-link/protocol.ts`](../src/js/core/stage-link/protocol.ts), which both ends import and both ends enforce.

**What the person controls.** Nothing opens until they press the button. **Pause AI** and **Disconnect** stay on the stage while the link is open, and both stop a show at once: its music, its words and what was still to come. Letting it go on starts the section over. A preset or a sound source they pick during a show stays, and the show carries on without touching it again. Autoplay waits while a show is on. **Keep this preset** holds the picture against an AI too. A code works once and lasts ten minutes. The link ends when they disconnect or close the tab, after half an hour without a command, or after three hours.

**What an AI cannot do.** Only the actions above exist.

- Music is data, not code: a small note language that is parsed, never evaluated. Strudel patterns are refused. A Strudel pattern is JavaScript, and one evaluated in the page can read its storage and use the network as the visitor.
- Reduce flashing and the flash limiter have no command. A preset is shown only when its measured flash risk is `none` or `low`, whatever the visitor's own setting is. Presets change at most every four seconds, and a sway takes at least four seconds a cycle.
- Words are shown as text, never as markup, and web addresses, email addresses and phone numbers are refused. Text cannot change more often than every second and a half, and a countdown at most every 0.4 seconds.
- A show follows the same rules: every preset in it is checked before it starts, and two preset changes are at least six seconds apart as written. It ends after 28 minutes even if its answers loop.
- Saved presets, history, files, the microphone and the page address are never sent. A reply holds a fixed set of fields, and the connector rebuilds it from those, so a doctored tab cannot pass text to the AI.

**Changing it.** The relay passes a command and its reply through without reading them, so a new action or reply field needs only the site released. Both ends still refuse what they do not know: a page from before an action existed answers `bad-request`.

**Limits.** 40 commands a minute and three at a time per link, 20 KB a command, 40 sections and 32 parts a show, 20 new links a minute per address.

**Try it locally.** Run `bun run dev`, and in another shell `bunx wrangler dev --config wrangler.sync.jsonc --port 8788`. Open `http://localhost:5173/?ai=1&stageLinkPort=8788`; `stageLinkPort` is read only on localhost. The tests drive the whole path with a stand-in for the Durable Object: `tests/unit/stage-link-room.test.ts` and `tests/unit/mcp-screen-tools.test.ts`.

### Agent Session (Stdio-only, requires Playwright)

These tools manage a persistent headless browser session so you can interact with a running visualizer across multiple calls. **Start here for any visual interaction.**

**Workflow:**
1. `start_agent_session` → get a `sessionId`
2. Use session tools to inspect, capture, tweak, and switch
3. `session_close` when done

| Tool                           | Input                                                                                                     | Output                                                                                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start_agent_session`          | optional `presetId`, `headless`                                                                           | Session ID, once the agent API reports the preset on stage (the visualizer opens in a persistent browser; a load that never gets there fails instead of returning a session)                     |
| `session_get_state`            | `sessionId`                                                                                               | Current state from the page's `__stims_agent.getState()`: preset id, title and author, engine state, audio energy (0-1), FPS, backend, shader execution, last page error, canvas size            |
| `session_capture_frame`        | `sessionId`, optional `waitMs`                                                                            | Path to captured screenshot                                                                                                                                                                      |
| `session_describe_frame`       | `sessionId`, optional `waitMs`                                                                            | Preset id, title and author, shader execution, image metrics (brightness, colourfulness, near-black) and the screenshot path                                                                     |
| `session_switch_preset`        | `sessionId`, `presetId`, optional `waitMs` (budget, default 15000)                                        | Confirmation once the new preset is on stage. Switches with `select-preset`, not a reload, so a running pattern, modulators and MIDI bindings carry over; an unknown id fails with close matches |
| `session_tweak`                | `sessionId`, `tweak` (natural language), optional `amount`                                                | Resolves the tweak against real field values, applies it in one commit, reports `from → to` per field plus diagnostics                                                                           |
| `session_apply_source`         | `sessionId`, `source` (.milk code)                                                                        | Applies source, **waits for the compile**, returns diagnostics with line numbers and whether the stage fell back                                                                                 |
| `session_editor_state`         | `sessionId`                                                                                               | Read-only: preset, error/warning counts, per-line diagnostics, dirty flag, fallback flag                                                                                                         |
| `session_set_fields`           | `sessionId`, `fields` (name → value)                                                                      | Sets several fields in ONE compile; returns the same diagnostics as `session_apply_source`                                                                                                       |
| `session_get_preset_source`    | `presetId` or `sessionId`                                                                                 | Raw .milk source code from disk                                                                                                                                                                  |
| `session_get_inspector_values` | `sessionId`, optional `filter`                                                                            | Live numeric field values from the compiled IR (no panel needs to be open)                                                                                                                       |
| `session_midi_set`             | `sessionId`, `target`, `value`                                                                            | Sets a field (zoom, warp, q1, any preset variable) as the virtual "Claude (MCP)" MIDI device, and says so when nothing was on stage to receive it                                                |
| `session_midi_cc`              | `sessionId`, `cc` (0-127), `value` (0-127)                                                                | Sends a raw CC value, resolved through the Claude device's current mapping; reports the target it drove, or that the CC is unmapped                                                              |
| `session_midi_bindings`        | `sessionId`                                                                                               | CC→target mappings for every known device, keyed by device id                                                                                                                                    |
| `session_midi_devices`         | `sessionId`                                                                                               | Known MIDI devices (physical + the virtual Claude channel) with connect state                                                                                                                    |
| `session_compare`              | `sessionId`, optional `settleMs`, `label`                                                                 | Before/after screenshot pair                                                                                                                                                                     |
| `session_watch`                | `sessionId`, optional `durationMs`, `intervalMs`                                                          | Timelapse frames + state snapshots over time                                                                                                                                                     |
| `session_vibe`                 | `vibe` (natural language description), optional `durationMs`                                              | Searches the preset catalog by keyword relevance, returns screenshots of top 3 matches                                                                                                           |
| `session_decide`               | `sessionId`, fixed `task`, optional `prompt`, `candidates`, `audioFile`, `videoFile`, `endpoint`, `apply` | Typed visual/audio judgment, suggestion, application status; explicit media upload to configured service                                                                                         |
| `session_close`                | `sessionId`                                                                                               | Releases browser resources                                                                                                                                                                       |

**Natural language tweaks supported by `session_tweak`:**
- Colors: "more blue", "more red", "more green", "warmer", "cooler"
- Brightness: "brighter", "darker"
- Motion: "more warp", "less warp", "more zoom", "faster", "slower", "more rot" / "spin faster", "less rot" / "spin slower"
- Audio / Dynamics: "more wave", "less wave", "more beat" / "higher beat sensitivity", "less beat"
- Quality: "more saturation", "more contrast", "more decay" (trails), "less decay"
- Deltas resolve against the preset's compiled values; fields the preset does not define are reported as skipped rather than silently succeeding

#### Reading back what an edit actually did

A failed edit and a successful one look the same on screen. The editor session
deliberately keeps rendering the **last good compile** when new source has
errors, so the visuals keep moving either way — a screenshot cannot tell you
which happened.

Every live-editing tool therefore returns compile state, and flags the case
that matters:

```
Source applied but DID NOT compile.
preset: Cerebral Demons (krash-cerebral-demons)
compile: 1 error(s), 0 warning(s)
buffer: 10729 chars, dirty=true

⚠ NOT RENDERING YOUR SOURCE. The compile failed, so the stage is still
showing the last good compile ("Cerebral Demons"). Fix the errors below
and re-apply.

diagnostics:
  error: line 3 — Unexpected character ";" in expression. (parse_error)
```

Rules of thumb:
- Prefer `session_set_fields` over several `session_midi_set` calls. Separate
  calls can interleave inside one compile window; a grouped call is one commit.
- Call `session_editor_state` after an edit you did not make through these
  tools (a UI interaction, an AI refine) to see where the buffer stands.
- `renderingFallback` is the authoritative "my edit is not on screen" signal.
  Do not infer success from a screenshot that still looks alive.

### Live performance (Stdio-only, requires Playwright)

These turn the session from something you inspect into something you play. The
rest of the session tools make _step_ changes; these add the audio half, give
gestures duration, let movement continue on its own, and let you hear the
result before deciding the next move.

| Tool                   | Input                                                                          | Output                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `session_play_pattern` | `sessionId`, `code` (Strudel), optional `cps`                                  | Plays a live-coded pattern as the session audio and drives the visuals with it. Calling it again replaces the running pattern — that is the live-coding loop                                                                         |
| `session_hush`         | `sessionId`                                                                    | Stops all patterns (audio only; the visualizer keeps rendering)                                                                                                                                                                      |
| `session_ramp`         | `sessionId`, `targets` (map), `durationMs`, optional `curve`, `from`           | Glides targets to new values over time, as one gesture. Returns when the gesture lands, so chained calls sequence a performance. A later ramp that takes over all its targets ends it early, and the reply names the targets it lost |
| `session_bind`         | `sessionId`, `target`, `depth`, `kind` (lfo/audio), + shape/rate/band options  | Binds a target to continuous modulation — an LFO or the audio itself                                                                                                                                                                 |
| `session_unbind`       | `sessionId`, optional `id`, `target`                                           | Removes modulators and returns the target to its resting value                                                                                                                                                                       |
| `session_macro`        | `sessionId`, `action` (define/run/list/delete), `name`, `steps`, `speed`       | A named, saved sequence of the same verbs you perform by hand                                                                                                                                                                        |
| `session_scene`        | `sessionId`, `action` (save/recall/list/delete), `name`, `durationMs`, `curve` | A named snapshot of every position plus active modulators; recall ramps into it                                                                                                                                                      |
| `session_listen`       | `sessionId`, optional `durationMs`, `intervalMs`, `includeSamples`             | Measures the live signal — RMS, bass/mid/treble, coarse tempo, fps/backend                                                                                                                                                           |

**Modulation composes with gestures rather than fighting them.** A modulator is
an _offset_, not an override — each frame the target is set to

```
centre + Σ(depth × shaped source)
```

where `centre` is the position `session_ramp` and `session_midi_set` move. So a
ramp can raise a parameter's resting value while an LFO keeps wobbling around
it. Modulators never write back into the centre; that is what stops the
resting value drifting on its own. Several may share a target; they sum, and
`min`/`max` clamp the result.

Modulation is deliberately frame-locked: when the page is not rendering there
is nothing to modulate. A hidden or backgrounded tab suspends
`requestAnimationFrame`, so `session_bind` reports a **stalled** warning rather
than letting you believe three active modulators are doing something.

**Macros and scenes are the performer's vocabulary**, persisted to
localStorage so they outlive a reload. Macro steps are the same verbs as the
live API (`ramp`, `set`, `waitMs`, `pattern`, `hush`, `bind`, `unbind`), so
anything performed by hand can be recorded without translation. Scenes capture
every target the runtime has driven plus the modulators running at the time,
and restore the modulators _before_ the ramp so the movement is already going
as the parameters arrive.

**Why these exist:**
- **Audio was unreachable.** Strudel lived only in `StrudelLabPanel` behind
  `?strudel=1`, so an agent could drive the visuals but could not play a note.
- **`session_midi_set` is a jump cut.** It posts one value and returns.
  A build or a drop is several targets moving together over bars, and
  `session_ramp` does exactly that. `curve: 'sine'` (the default) eases in and out
  like a hand on a fader.
- **`audioEnergy` telemetry is a frozen snapshot.** It only updates between
  engine emissions, so polling it cannot tell silence from a stalled reading.
  `session_listen` taps an AnalyserNode on the real audio graph, and labels its
  `source` as `stream` or `telemetry` so a fallback reading is never mistaken
  for a measurement.

Both halves run through `window.__stims_live`
(`src/js/frontend/live-performance.ts`), so a human at the devtools console
drives the same runtime.

### Performing a piece:

```
start_agent_session(headless=false)
→ session_play_pattern(code='stack(s("bd*4"), s("hh*8").gain(.4))', cps=0.5)
→ session_listen                       # confirm it is audible, check the tempo
→ session_bind(target="zoom", depth=0.04, kind="audio", band="bass", attack=8)
                                       # kick punches zoom, continuously
→ session_bind(target="warp", depth=0.8, kind="lfo", cycles=0.25)
                                       # slow breath, locked to the pattern
→ session_ramp(targets={"warp": 2.4, "decay": 0.98}, durationMs=6000)   # build
→ session_scene(action="save", name="peak")
→ session_ramp(targets={"warp": 0.6}, durationMs=1200, curve="exp")     # drop
→ session_scene(action="recall", name="peak", durationMs=4000)          # back up
→ session_hush
```

`session_listen` after `session_play_pattern` is the loop that matters: it is
the only way to know the pattern is actually reaching the analyser, and its
tempo estimate independently confirms the `cps` you asked for.

### Building a vocabulary:

```
session_macro(action="define", name="drop", steps=[
  {"unbind": {"target": "warp"}},
  {"ramp": {"targets": {"warp": 0.4, "decay": 0.9}, "durationMs": 900, "curve": "exp"}},
  {"waitMs": 400},
  {"bind": {"target": "warp", "depth": 0.6, "source": {"kind": "lfo", "cycles": 1}}},
  {"ramp": {"targets": {"warp": 2.0}, "durationMs": 3000}}
])
→ session_macro(action="run", name="drop")
→ session_macro(action="run", name="drop", speed=2)   # same shape, twice as fast
```

Define once, call by name for the rest of the set. `speed` scales every
duration in the macro, so one definition covers the half-time version.

### Automation (Stdio-only)

| Tool               | Input                                       | Output                                                                                          |
| ------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `run_quality_gate` | optional `scope`, `timeoutMs`               | Structured pass/fail output                                                                     |
| `capture_preset`   | `presetId`, optional `duration`             | Opens visualizer with preset, returns screenshot, whether audio started, and any console errors |
| `preview_gallery`  | optional `query`, `count` (1-6), `duration` | Screenshots of multiple presets in sequence                                                     |

### Compiler inspection (Stdio-only)

A preset that renders wrongly looks the same whether the parser misread an
expression, the shader failed to lower, or the per-pixel block fell off the GPU
path. These read the intermediate stages directly, so the cause is a lookup
rather than a guess. Neither needs a browser.

| Tool                     | Input                                      | Output                                                                                                                                                           |
| ------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inspect_eel_ast`        | `source` (EEL), optional `startLine`       | Parsed AST statement tree (assignments, `loop`/`while` bodies, expressions) plus parser diagnostics                                                              |
| `inspect_preset_lowerer` | `presetId` or `filePath`, optional `stage` | `summary` (default): shader lowering, GPU field lowering, diagnostics. `glsl` / `wgsl`: generated shader source. `uniforms`: shader controls and custom samplers |

Note that `inspect_preset_lowerer`'s `lowered to GPU field: no` is common and is
usually the answer to "why does this preset cost more per frame than it should"
— the WebGPU field path silently falls back to the CPU transform when the
per-pixel block cannot be lowered.

## Agent Workflow Examples

### Browse and learn about presets:

```
list_presets → search_presets("ambient") → describe_preset("best-match") → open_preset_url
```

### See what a preset looks like:

```
start_agent_session(presetId="shifter-snakeskin") → session_capture_frame → session_close
```

### Vibe coding loop (describe → see → tweak → compare):

```
start_agent_session → session_vibe("dark purple storm")
→ session_get_preset_source("best-match")
→ session_tweak("more blue and increase warp")
→ session_compare
→ session_tweak("brighter")
→ session_compare
→ session_close
```

### Inspect and modify a running visualizer:

```
start_agent_session → session_get_state
→ session_get_inspector_values(filter="wave")
→ session_set_fields({ "wave_r": 0.9, "wave_g": 0.2, "wave_b": 0.6 })
→ session_describe_frame
→ session_compare
→ session_close
```

### Edit preset code and confirm it compiled:

```
start_agent_session → session_get_preset_source
→ session_apply_source(<edited .milk>)      # returns diagnostics, not a guess
→ (if errors) fix the reported lines → session_apply_source again
→ session_editor_state                      # confirm errorCount 0, no fallback
→ session_capture_frame → session_close
```
Do not move on from `session_apply_source` without reading its output. When it
reports `NOT RENDERING YOUR SOURCE`, the picture on screen is the _previous_
preset and a screenshot will look perfectly healthy.

### Perform live as a virtual MIDI device:

```
start_agent_session(headless=false) → session_midi_bindings (see what's mapped)
→ session_midi_set("warp", 1.4) → session_midi_set("zoom", 1.05)
→ session_midi_cc(1, 90) → session_capture_frame → session_close
```
`headless=false` opens a real, visible browser window — plug a physical
controller into that same window's tab to co-perform alongside Claude, since
both drive the engine through the same live-binding pipeline.

## Starting the Server

```bash
bun run mcp
```

The server connects over stdio. Claude Code starts it from the repository's `.mcp.json` once the `stims` server is approved; other MCP clients should launch this command from the repo root.

Session tools drive a browser the server launches. To act on the tab a person already has open on `bun run dev`, use the [live channel](./agents/browser-automation.md#on-the-tab-you-are-watching-the-live-channel) instead.

## Hosted endpoint (toil.fyi/mcp)

`https://toil.fyi/mcp` serves the documentation, catalog and screen tools over streamable HTTP. It needs no account, key or OAuth step.

**Add it to a client:**

- Claude (web or desktop): Settings → Connectors → Add custom connector, URL `https://toil.fyi/mcp`.
- ChatGPT: in developer mode, add a connector with the same URL and no authentication.
- Claude Code: `claude mcp add --transport http stims https://toil.fyi/mcp`.
- Anything else that speaks streamable HTTP: point it at the URL. 2026-07-28 and 2025-era clients both work; 2025-era traffic is served statelessly, so `GET` and `DELETE` answer `405`.

**What it will not do:** start a browser, run checks, call a model or store anything about a visitor. It reaches a page only through a code that page's owner handed over. The session, performance, decision and automation tools are stdio-only, and the paid `/api/*` model routes are not reachable through it.

**Limits** (`scripts/mcp-http.ts`), because the endpoint is public and unauthenticated:

| Limit | Value | Why |
| --- | --- | --- |
| Request body | 64 KB (`413` above it) | Real tool calls are under 1 KB. |
| Requests per visitor | 60 a minute, keyed on `cf-connecting-ip` (`429` with `Retry-After`) | Bounds CPU per caller. Counted in each isolate's memory, so it is a brake rather than a global quota; no binding or storage is involved. |
| Catalog reads | Parsed once per isolate every 5 minutes, through the site's `ASSETS` binding | `catalog.json` is about 2.5 MB; reading it per call would spend most of the CPU budget. |
| Subscription streams | 16 open per isolate | Nothing here needs them. |

Apart from the screen tools, which have [limits of their own](#playing-on-somebodys-screen-hosted), every tool is a read, so a determined caller can cost CPU time and nothing else. If that ever matters, a Cloudflare rate-limiting rule on `/mcp` is the next step, and it needs no code change.

**Test it locally:** `bun run site:dev`, then

```bash
curl -s -X POST http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The site bundle has no `nodejs_compat` flag, so nothing the endpoint imports may use `node:` modules: a top-level `node:` import would stop the whole site Worker loading. Markdown sources are imported `with { type: 'text' }` for the same reason; Bun and the Pages Functions bundler both honour it.

**Registry listing:** the endpoint can be listed in the official MCP Registry as a remote server (`io.github.zz-plant/stims`, transport `streamable-http`, URL above). Publishing is a manual, public step (`mcp-publisher login github` then `mcp-publisher publish` with a `server.json`) and is not done by any script here.

## Optional decision models

`session_decide` is stdio-only and uses `STIMS_DECISION_ENDPOINT` or an explicit endpoint. Visual tasks capture one reduced stage JPEG unless a video is supplied. Sound tasks require an explicit local WAV/MP3 or WebM/MP4 clip with sound; the tool opens no microphone and records no session audio. Passing a file authorizes sending that file to the configured service.

The default is a suggestion. `apply: true` can select only an accepted preset from the supplied shortlist or a saved scene offered to the model. New source, preset, control, or scene changes during inference invalidate application. Scene recall uses the local four-second ramp; a superseded ramp is reported as unapplied. Make occasional phrase-level choices, then let local DSP and ramps drive frames. Question keys, request examples, and evidence limits are in [Decision models](./DECISION_MODELS.md), also available through `read_doc_section`.
