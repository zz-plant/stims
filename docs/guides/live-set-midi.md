# Playing Stims from Ableton Live

A DAW can drive Stims through a virtual MIDI port named **Stims**. When Stims
sees a port with that name it loads a fixed layout for it, and
[`stims-live-set.mid`](./stims-live-set.mid) is a 16-bar clip that plays that
layout, ready to drop into a set. The steps below use Ableton Live; any DAW that
can send MIDI to a port and play a `.mid` file works the same way.

Stims reads MIDI in Chrome or Edge. Safari has no Web MIDI.

## 1. Make a port called Stims

**macOS.** Open Audio MIDI Setup, choose Window → Show MIDI Studio, and
double-click **IAC Driver**. Tick **Device is online**, then rename the port
(usually "Bus 1") to `Stims`.

**Windows.** Windows has no built-in virtual port. Install loopMIDI (free, by
Tobias Erichsen) and add a port named `Stims`.

The name is what matters: Stims matches any input port whose name contains
"Stims", and leaves other virtual ports alone.

The port only carries MIDI into Stims. A virtual port hands back whatever is
sent to it, so Stims sends nothing on it: no pad lights, no fader moves and no
clock. Tempo goes one way, from Live to Stims.

## 2. Point Ableton at it

1. In Live's Settings (Preferences in older versions), open **Link, Tempo &
   MIDI**. On the output row for the Stims port, turn on **Track**, and turn on
   **Sync** if you want Stims to follow Live's tempo.
2. Make a MIDI track and set **MIDI To** to the Stims port, channel 1.
3. Drag `stims-live-set.mid` onto a clip slot on that track.

## 3. Connect Stims

Open Stims, then Settings → **Hardware and MIDI** → **Connect MIDI controller**. Stims says
"Stims live-set port connected" and lists what the port drives. Press play in
Live: the clip changes preset on bars 1 and 9, steps the waveform on bars 5 and
13, and lets zoom, warp and rotation drift. With Sync on, Stims shows
"Following MIDI clock at 120 BPM" and takes its tempo from Live instead of
guessing it from the audio.

If you had already mapped the port by hand, Stims keeps your mapping. Remove
those mappings under Hardware and MIDI and reconnect to get the layout.

## The layout

| Live sends              | Stims does                    |
| ----------------------- | ----------------------------- |
| CC 20                   | zoom, 0.8 to 1.3              |
| CC 21                   | warp, 0 to 2.5                |
| CC 22                   | rotation, -0.3 to 0.3         |
| CC 23                   | decay, 0.85 to 1.0            |
| CC 24 to 27             | q1 to q4, 0 to 1              |
| CC 28                   | the crossfader into the queue |
| C1 (note 36)            | a random preset               |
| C#1 (37)                | back to the previous preset   |
| D1 (38)                 | play the next queued preset   |
| D#1 (39)                | queue the current preset      |
| E1 (40)                 | next waveform                 |
| F1 (41)                 | tap tempo                     |
| F#1 (42)                | calm the visuals              |
| G1 (43)                 | reset the mood dials          |

Notes 36 to 43 are the first eight pads of a Drum Rack, so a rack on the Stims
track lines up with no remapping. Note names follow Live, where middle C is C3.

## Writing your own clips

Draw notes on C1 to G1 to fire commands. To move a dial, open the clip's
**Envelopes** box, pick **MIDI Ctrl**, then the CC number from the table, and
draw the curve. If your version of Live brings in the clip's notes but not its
dial curves, draw them this way; the notes alone still change presets.

Every pad runs its command once on the press, so a note held for a bar does the
same as a short one.

## Flashing

The layout keeps pads off brightness: no pad gates, toggles or blacks out the
picture, and the clip fires a command at most every four bars. Stims' flash
governor still watches the screen whatever drives it, and dims any swing that
would cross three flashes a second. A preset can still flash on its own, so
turn on **Reduce flashing** in Settings for an audience you don't know. If you
map a pad to black out the picture yourself, keep its notes more than a second
apart.

## Hardware alongside Live

A controller plugged into the same computer can drive Stims directly while Live
plays the clip; each device keeps its own mapping. Stims loads a factory
mapping for the Korg nanoKONTROL2, Novation Launch Control XL and Arturia
MiniLab 3 when they connect, and any other controller can be mapped with learn
under Hardware and MIDI.

**DJ controllers.** Stims reads a control's CC or note number and ignores its
MIDI channel. Two-deck DJ controllers send each deck's matching control on its
own channel, so deck A's and deck B's filter knobs reach Stims as the same
control. Until Stims tells channels apart, use the DJ software or mixer for
tempo (send MIDI clock to Stims, as with Live's Sync above) and a separate
small controller, or one deck's worth of controls, for the visuals.
