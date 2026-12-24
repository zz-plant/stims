# The daily check on the owner's Mac

At most five minutes a day, a small job on the owner's Mac draws Stims on a real graphics card and looks for four things:

| Looks for | How |
| --- | --- |
| Presets that are blank on WebGPU | A new batch each day, on the simulated clock, until all of them have had a turn. Then it starts over |
| Presets that flash although the catalog calls them calm | The same frames, counted by [`flash-guard`](../packages/flash-guard/README.md) |
| Freezes when switching presets | The longest frame in three switches between the same three presets, with the demo track playing |
| Slower drawing | Script time per frame in those three presets |

It needs no agent and no GitHub Actions. It is the only scheduled job of its kind: the owner asked for this one on 2026-12-24, and the rule against new scheduled jobs in [AGENTS.md](../AGENTS.md) still stands.

## Commands

Run these in a Stims checkout on the Mac.

| To | Run |
| --- | --- |
| Turn it on | `bun run daily-check on` |
| Turn it off | `bun run daily-check off` |
| Do a check now | `bun run daily-check run` |
| Test some presets, recording nothing | `bun run daily-check run --ids=a,b` |
| See what it has found | `bun run daily-check status` |
| Have a preset tested first | `bun run daily-check queue <id> --why="…"`, then commit the file ([below](#asking-it-to-look-at-a-preset)) |
| Move it to a newer Stims | `git pull`, then `bun run daily-check approve` |

`on` needs [Bun](https://bun.sh) and Google Chrome. To open issues it also needs the `gh` tool, signed in; without it, findings stay in `status`.

## What it puts on the Mac

- One folder, `~/Library/Application Support/Stims daily check`. It holds a copy of the approved commit with its packages (about 1 GB), the results and a log.
- One job file, `~/Library/LaunchAgents/fyi.toil.daily-check.plist`. macOS shows a "Background Items Added" notice when it appears.

`off` removes the job file. Delete the folder to remove the rest.

## It runs only a version you approved

Library updates [merge by themselves](./AUTO_MERGE.md), so the newest `main` can hold code nobody has looked at. `approve` copies the commit you are on, installs the packages its lockfile names without running their install scripts, builds the site, and checks that it draws. Only then does the daily job switch to it. Nothing else changes the version, and the job never downloads code.

So a slower or broken release shows up the day after you approve it, not the day after it ships.

## Asking it to look at a preset

An agent in the cloud has no graphics card. When a change could draw differently on a real one, queue the presets that show it, in the same pull request:

```bash
bun run daily-check queue geiss-casino --why="blur target order changed"
```

This adds them to [`scripts/daily-check-queue.json`](../scripts/daily-check-queue.json). Once the owner approves a version that has the file, the next check tests those presets right after its own retests, once per version, inside the same five minutes. The queue holds ten. It changes no schedule and approves nothing.

A failure is reported the usual way, after it repeats on another day. A pass shows only in `status` on the Mac. Take an entry out in your next change once it has been answered.

## When it runs

macOS starts the job every half hour, and it stops at once unless:

- the Mac is plugged in,
- nobody has touched the keyboard or pointer for three minutes,
- nothing is keeping the display on, such as a film or a call.

A sleeping Mac starts nothing, and a day that never offers a moment is skipped. If somebody comes back during a run, it stops after the preset it is on and uses the rest of the day's five minutes later. The five minutes are a hard limit: a timer ends the run even if something is stuck.

It uses its own Chrome with an empty profile: no window, no Dock icon, no sound, and no access to your tabs or sign-ins. Its pages can reach only the copy of Stims on the Mac.

## When it reports

One bad result is never reported.

- **Presets.** A failure is tried again at once in a new page with longer to start, and a blank picture is compared with WebGL. Then it has to fail the same way on another day. Suspects are first in line.
- **Freezes and slow drawing.** Each of the last three days has to be well over normal: at least 1.5 times and 60 ms more for a switch, 1.3 times and 1.5 ms more for a frame. Normal is the median of the first five days on that graphics card. A switch that holds a frame for over 200 ms three days running is reported whatever is normal. Days when the Mac is busy are not timed.
- **The Mac itself.** Each run starts with a preset known to draw. If that is blank, nothing else is tested, and three such days in a row are reported as one problem. If many presets fail at once, the whole batch is thrown away.

Two findings stay in `status` because nothing broke: presets blank on WebGL too, and presets that flash but have no rating yet.

Problems go in one GitHub issue, posted from the account `gh` is signed in to. The job edits it when the list changes and closes it when everything passes. If you close it, that means "known": the job stays quiet about those until they pass and break again. The issue is public. It holds preset names, measurements, the Stims version and the graphics card's name, and nothing else from the Mac.

## What it can't see

- Safari, phones, and graphics cards other than this Mac's.
- Time spent on the graphics card itself. Script time and long frames are measured; a shader that costs more but still fits in the frame is not.
- The real beat of real music. Presets are tested with a synthetic signal.

## Trying it without a graphics card

`STIMS_DAILY_SOFTWARE=1` draws WebGPU in software (SwiftShader), with smaller and fewer frames. It shows that the check works, takes about ten seconds a preset, and its timings mean nothing. Use another folder and a Chromium from `bun run lab:cloud-browser`:

```bash
STIMS_DAILY_SOFTWARE=1 STIMS_DAILY_HOME=/tmp/daily bun run daily-check approve
STIMS_DAILY_SOFTWARE=1 STIMS_DAILY_HOME=/tmp/daily bun run daily-check run
```

Off macOS, and with `STIMS_DAILY_NO_POST=1` on it, the issue is printed instead of posted.
