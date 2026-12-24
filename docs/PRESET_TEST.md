# Every preset, tested

On 2026-12-23 all 1,790 catalog presets were rendered with music and again in silence, to answer two questions about each one: does it draw a picture, and does the music change that picture?

| Result on WebGL | Presets |
| --- | --- |
| Draws, and the music clearly changes the picture (10% of it or more) | 1,427 |
| Draws, and the music changes it a little (2% to 10%) | 124 |
| Draws, and looks the same with or without music | 108 |
| Blank: black, one flat color, or too dim to see | 131 |

Every preset got a result, so none is listed as unmeasured. The result for each preset is in [preset-test-2026-12-23.csv](./evidence/preset-test-2026-12-23.csv).

## Most of the failures are ours

1,743 of the presets came to Stims from [Butterchurn](https://github.com/jberg/butterchurn), so most failures could be played there too, with the same song.

| In Stims | Butterchurn draws it and it follows the music | Butterchurn draws it, no reaction | Blank there too | Not a Butterchurn preset |
| --- | --- | --- | --- | --- |
| Blank (131) | 101 | 10 | 14 | 6 |
| No reaction (108) | 34 | 53 | 14 | 7 |

111 blank presets and 34 that ignore the music play properly in Butterchurn, so Stims is what goes wrong there. The causes have not been traced. Many of the blank ones come in families, which suggests a few shared causes: `orb-*`, `rovastar-loadus-*fractaldrop*`, `vovan-geiss-bass-with-flover-feedback-mix*`, `flexi-fishbrain-warpcraft*`, `flexi-lorenz-chaser*`, `flexi-infused-with-the-spiral*`, `eo-s-phat-spectrum-bubble*` and `suksma-*`. `orb-lava-lamp` starts well and goes black for good when the sound dips.

The 53 that react in neither player are probably meant to be that way: they move on their own clock.

## On WebGPU

The test itself runs on WebGL. The 131 blank presets were also opened on toil.fyi with WebGPU, on an Apple M1 Max, with a synthetic beat: 93 had no picture for at least half of the sampled frames there too, and 38 drew. The other 1,659 were not opened on WebGPU, so a preset that fails only there is not in this list. The [daily check](./DAILY_CHECK.md) looks for those.

## Proposal

Nothing is hidden, removed or re-ranked by this test.

1. Fix the 111 blank presets that draw in Butterchurn, one family at a time. Start with the 82 that are blank on WebGPU too, which the player uses wherever the browser has it.
2. Then the 34 that react there and not here.
3. Decide on the 5 that are blank everywhere: in Butterchurn, and in Stims on WebGL and WebGPU. They are the only ones with a case for hiding: `brainstain-re-entry`, `orb-acid-lamp`, `redi-jedi-studio-music-shimmering-love`, `rovastar-zylot-crystal-ball-many-visions-mix`, `shifter-robotopia`. The other 9 that are blank in Butterchurn draw on WebGPU.

<details>
<summary>Blank in Stims, draws in Butterchurn (111)</summary>

`amandio-c-flashy-thing`, `bdrv-al-eo-s-phat-intergalactic-conquest-flag2b`, `bdrv-al-eo-s-phat-intergalactic-fuzzball`, `bdrv-al-phat-and-eo-s-shapes-are-cool-slow-colour-melting-edit-bdrv-et-al-rmxmix32`, `bdrv-al-zylot-pinwheelw`, `beta106ain-roto-mix3`, `cope-keanu-reeves-is-a-bad-actor`, `cope-matrixcode7`, `cope-the-neverending-explosion-of-red-liquid-fire`, `cope-the-red`, `eo-s-glowsticks-v2-03-music-shifter-edit-b-stahl-s-reactive-rmx-v2i2-feat-flexi-phat`, `eo-s-phat-cubetrace-cybercity-madness-remix-mash0000-evaporating-crystal-pharma`, `eo-s-phat-eater-v2`, `eo-s-phat-shipwreaked-v3`, `eo-s-phat-spectrum-bubble-field`, `eo-s-phat-spectrum-bubble-field-geiss-softened`, `eo-s-phat-spectrum-bubble-new-colors-v2`, `eosphat-shipwreakedv5b`, `evet-flexi-rainbox-splash-poolz`, `flexi-dawn-has-broken`, `flexi-fishbrain-warpcraft`, `flexi-fishbrain-warpcraft-random-mashup`, `flexi-fishbrain-warpcraft-random-mashup-3`, `flexi-fishbrain-warpcraft-random-mashup-4`, `flexi-fishies`, `flexi-gold-plated-maelstrom-of-chaos-mirrorized`, `flexi-impulse-drive`, `flexi-infused-with-the-spiral`, `flexi-infused-with-the-spiral-bc-cn-jelly-v4`, `flexi-infused-with-the-spiral-jelly-4-x-cn`, `flexi-invisible-chains-securing-you-don-t-move-cn-bc-jelly-4`, `flexi-jelly-fish-mandala`, `flexi-jellyfish-jam`, `flexi-lorenz-chaser-accidental-shader-lock-mashup-ripples`, `flexi-lorenz-chaser-jelly-v3`, `flexi-lorenz-chaser-stahl-s-rainbow-multiply-mix-2-jelly-v2`, `flexi-phat-fractal-star-child-restless`, `flexi-rovastar-fractopia-blame-hexcollie`, `flexi-stahlregen-geiss-tobias-wolfboi-space-gelatine-burst-mash0000-chromatidal-pool-mirror-blasphemy`, `flexi-stahlregen-jelly-spin-off`, `flexi-truly-soft-piece-of-software-this-is-generic-texturing-jelly`, `geiss-bas-relief-mash0000-restructure-society-one-sheep-at-a-time`, `geiss-digitunnel`, `goody-clouded-reason-revisited`, `goody-lights-in-the-sky`, `goody-lsd-zoomtunnel`, `hexcollie-melodic-pulsing-leds-mash0000-dou-fu-qing-jin-qing-zuo-bitch`, `idiot-9-7-02`, `idiot-9-7-02-remix-2`, `inside-a-black-whole-adamfx-2-martin-another-kind-of-groove-ati-fix-ft-raron-flexi-and-rovastar-adamfx-remix-uh-huh-6-ngorng`, `krash-snowflake-halo`, `luxxx-growing-alien-organs-i`, `martin-city-of-shadows`, `martin-lock-and-release-ss`, `martin-sphery-tales-slow-version`, `mig-082-version2`, `mig-101`, `mig-146`, `mig-171-version2`, `mig-208`, `mstress-cleaning-a-path-painterly-crossfire`, `mstress-scattered-gravity-smoked-mix`, `orb-crysal-storm`, `orb-dark-omen`, `orb-fireworks-fusion`, `orb-fireworks-sparkle`, `orb-inferno`, `orb-lava-lamp`, `orb-magma-pool`, `orb-planetary-alignment-acid-burn`, `orb-quicksand`, `phat-eo-s-2ct2v5`, `rovastar-flexi-loadus-geiss-tone-mapped-fractaldrop-4-moebius-edit`, `rovastar-geiss-hyperkaleidoscope-glow-2-motion-blur`, `rovastar-geiss-hyperkaleidoscope-glow-2-motion-blur-jelly`, `rovastar-krash-rainbow-deflection`, `rovastar-loadus-fractaldrop-active-sparks-mix`, `rovastar-loadus-fractaldrop-active-sparks-mix-steady`, `rovastar-loadus-geiss-fractaldrop-cauliflower-mix`, `rovastar-loadus-geiss-fractaldrop-psychedelic-mix`, `rovastar-loadus-geiss-fractaldrop-spinning-mix`, `rovastar-loadus-geiss-fractaldrop-tone-mapped-mix`, `rovastar-loadus-geiss-fractaldrop-triple-mix`, `rovastar-loadus-geiss-tone-mapped-fractaldrop`, `rovastar-loadus-geiss-tone-mapped-fractaldrop-4`, `rovastar-loadus-geiss-tone-mapped-fractaldrop-7b`, `rovastar-loadus-geiss-tone-mapped-fractaldrop-7c`, `rovastar-loadus-zylot-fractaldrop-spark-machine-v2-0`, `rovastar-solarized-space`, `rovastar-voov-s-naked-movement-pincushion-mix`, `shifter-digi`, `shifter-geiss-neon-pulse-glow-mix`, `shifter-neon-pulse-reactive`, `stahlregen-boz-eo-s-geiss-phat-rovastar-zylot-machine-code-jelly`, `stahlregen-boz-eo-s-geiss-phat-rovastar-zylot-machine-code-relief-block-mix`, `stahlregen-flexi-geiss-martin-rovastar-tides-martin-s-metallics`, `stahlregen-flexi-geiss-rovastar-unchained-blurred-echoes-reflecto-fucukp`, `stahlregen-flexi-psychotic-flower-gelatine-burst`, `stahlregen-geiss-phat-studiomusic-rovastar-cataracts-jelly-v2`, `suksma-blatantic-emissarial-crotch`, `suksma-diploautomatic-autoimmunity-vs-passivematic-aggpressive-float-dev`, `suksma-gaeomaentaec-log-smell-2-steaming-wienies2`, `suksma-tech-support-for-the-dead`, `suksma-vector-exp-1-couldn-t-not`, `tag-cradle-of-life-remix-of-yin-315`, `vovan-geiss-bass-with-flover-feedback-mix`, `vovan-geiss-bass-with-flover-feedback-mix-2`, `vovan-geiss-bass-with-flover-feedback-mix-2b`, `vovan-geiss-bass-with-flover-feedback-mix-3`, `vovan-geiss-bass-with-flover-feedback-mix-orig`, `zylot-krash-snowflake-halo-ice-cube-mix`

</details>

<details>
<summary>Blank in both (14)</summary>

`benjam-zylot-dust-on-the-lens-light-of-the-ancient-ones-mix`, `brainstain-re-entry`, `flexi-alien-fader`, `flexi-geiss-tokamak-fallout-repellor`, `flexi-mom-why-the-sky-looks-different-today`, `flexi-working-with-infinity`, `geiss-flexi-martin-disconnected`, `martin-adrift-on-a-dead-planet-lard-mix`, `orb-acid-lamp`, `redi-jedi-studio-music-shimmering-love`, `rovastar-starquake-sunquake-md2-mix`, `rovastar-zylot-crystal-ball-many-visions-mix`, `shifter-robotopia`, `stahlregen-flexi-dots-layered`

</details>

<details>
<summary>Blank in Stims, not a Butterchurn preset (6)</summary>

`dbleja-hovering-over-mars`, `dbleja-hovering-over-pluto`, `dbleja-inside-the-tree-blue-mix`, `eos-matrix-cube-c`, `pieturp-sunflare`, `shifter-snakeskin`

</details>

<details>
<summary>No reaction in Stims, reacts in Butterchurn (34)</summary>

`adamfx-2-geiss-mash-up-sphere-xibit-graffiti-warp-me-tydye4`, `amandio-c-odd-star`, `amandio-c-salty-beats-spiral`, `eo-s-geiss-sarc-c-phats-zoom-mix-reflecto`, `flexi-dimensions-projection-and-abstraction`, `flexi-fishbrain-geiss-martin-tokamak-witchery`, `flexi-fishbrain-martin-witchery`, `flexi-fractal-jellyfish-moebius-mix`, `flexi-gold-plated-maelstrom-of-chaos`, `flexi-hue-tube`, `flexi-julia-fractal`, `flexi-layered`, `flexi-multiverse`, `flexi-multiverse-random-mashup`, `flexi-reality-tunnel`, `geiss-aurora`, `geiss-feedback-2`, `geiss-flexi-lorenz-chaser-accidental-shader-lock-mashup-ripples-emboss`, `geiss-fractal-relief`, `geiss-mstress-cleaning-a-path-painterly-crossfire-crisp-emboss-mix`, `geiss-skin-dots-10`, `geiss-skin-dots-10b`, `luxxx-growing-alien-organs-iii-pizen`, `martin-diabolo`, `martin-fishbrain-flexi-lasercutting-binary-trees`, `martin-fishbrain-flexi-lasercutting-binary-trees-random-mashup`, `martin-fishbrain-flexi-lasercutting-binary-trees-random-mashup-2`, `martin-fishbrain-flexi-lasercutting-binary-trees-random-mashup-3`, `martin-qbikal-surface-turbulence`, `mig-056`, `mig-211`, `orb-liquid-fire`, `phat-2c-b6`, `raron-flexi-milkdrop-fibers-on-fire`

</details>

<details>
<summary>No reaction in Stims, blank in Butterchurn (14)</summary>

`adamfx-2-geiss-mash-up-angelic-staine-glass-chapters-6`, `adamfx-2-geiss-mash-up-angelic-staine-glass-chapters-6-1`, `adamfx-2-geiss-mash-up-sphere-xibit-graffiti-warp-me-tydye7`, `amandio-c-fume`, `flexi-goody-the-prayerwheel-misplaced-prayers`, `flexi-moebius-transformation-random-texture-mix`, `flexi-the-prayerwheel`, `flexi-what-to-do-with-the-inside-of-a-torus-easily-customizable-moebius-spiral-template`, `flexi-when-monopolies-were-the-future-simple-warp-non-reactive-moebius`, `geiss-explosion`, `geiss-explosion-mod-1`, `geiss-mash-up-3`, `martin-test`, `tripgnosis-negative-photon-burn`

</details>

<details>
<summary>No reaction in Stims, not a Butterchurn preset (7)</summary>

`eos-ether`, `eos-phat-linear-clouds-v2`, `eos-phat-magnetosphere-13-pulsar`, `rovastar-mosaics-of-ages`, `stims-harmonic-garden`, `stims-liquid-light`, `stims-living-geometry`

</details>

<details>
<summary>No reaction in either (53)</summary>

`414-bowel-rebranding-pr-whore-skinned-to-the-teeth-shader-serial-killer-common-glut`, `aderrasi-potion-of-spirits`, `amandio-c-pole-shf-fab-candiria-pull-ap5-made-to-believe-i-don-t-matter`, `cope-ferrofluid`, `cope-strange-attractor-flexis-let-it-grow-mix-jelly-5-56-volume-noise-zoom-in`, `cope-strange-attractor-flexis-let-it-grow-mix-stahlregens-jelly-after-burner`, `cope-wip-strange-attractor-2`, `eo-s-geiss-glowsticks-v2-02-relief-mix`, `eo-s-glowsticks-v2-02`, `eo-s-glowsticks-v2-02-geiss-hpf`, `eo-s-nematodes-e-daemon`, `eo-s-phat-chasers-11-sentinel-c`, `eo-s-phat-chasers-11-sentinel-c-jelly-v2`, `eo-s-phat-chasers-11-sentinel-c-jelly-v4-x`, `eo-s-phat-emergent-factors`, `eo-s-pointfield-01-complex`, `eo-s-starburst-01`, `flexi-amandio-c-organic4-columns`, `flexi-bdrv-acid-etching-jelly-v5-5`, `flexi-bdrv-va-ultramix-148-fucking-infinity-mix`, `flexi-blame-moebius`, `flexi-flow`, `flexi-geiss-stahlregen-tokamak-jelly-infusion`, `flexi-gimme-color`, `flexi-gravitational-chaos`, `flexi-julia-set-illuminating-example`, `flexi-julia-set-illuminating-example-parameter-play`, `flexi-julia-set-shader-example`, `flexi-julia-set-shader-example-2`, `flexi-julia-set-shader-example-2-geiss-sharpen-mix`, `flexi-learning-curve`, `flexi-motion-blurred-moebius-fractal-early-alpha-version`, `flexi-stahlregen-jelly-space`, `flexi-stahlregen-organic-canvas`, `flexi-undercurrents-2-bccn-jelly-v4`, `geiss-explosion-mod-2b`, `geiss-rovastar-tokamak-naked-intrusion-mix`, `goody-eo-s-martin-nematodes-jelly-v3`, `goody-eo-s-martin-nematodes-reverse-jelly-v3`, `hexcollie-wings`, `martin-butterflies`, `martin-crystal-alley`, `martin-invasion`, `martin-mandelbox-explorer-high-speed-demo-version`, `martin-on-silent-paths`, `martin-orbit-trap-playground`, `martin-stahlregen-martin-in-da-mash-12`, `martin-sunset-over-the-river`, `martin-the-forge-of-isengard-flexi-s-moebius-transformation-vs-logarithmic-spiral-mix`, `phat-ripplenebula99h-eo-s-mod-mod6`, `yin-311-ocean-of-light-bouncing-off-mix`, `yin-385-magic-ride-distance-based-hue`, `zylot-spiral-hypnotic-phat-double-spiral-mix`

</details>

## How it was done

`bun run lab:preset-test` ([script](../scripts/test-every-preset.ts), [rules](../scripts/preset-test-metrics.ts)) loads a preset, resets its clock, random seed and picture buffers, and steps it through a song. Then it resets and steps through the same moments in silence. Two silent runs come out identical, so a difference between the passes was caused by the sound. The song is synthesized, at 100 beats a minute, and goes through the same analyser as live sound.

- A preset draws when at least half of the frames have a picture, by the rule that preview captures are judged by.
- It reacts by the share of the picture that visibly changes.
- The first pass is small and short: 480x270 at reduced quality, from 1.5 s to 4.5 s. A failure was tested again at full quality after 6 s, and counts only if it failed both times.

Pictures from the failures, and from about 40 that passed, were checked by eye next to Butterchurn's.

An early version of the test let the last preset's picture leak into the next one. It was fixed, and 969 presets were tested again: every one that had failed or barely passed, and a sample of the others. In a random 304, two changed grade, so the first result stands for the 821 that were not repeated.

## What it can't tell

- Whether the picture keeps the beat. It shows that sound changes the picture.
- How a preset looks with real music. A preset that waits for something the test song lacks reads as no reaction.
- Whether it looks right. A picture that differs from the original still counts as drawn.
- What happens after the first ten seconds or so.

## A fault this turned up in the flash ratings

`lab:flash-audit` reads the screen with `gl.readPixels` after the player has drawn. Since August, a preset that uses blur leaves a blur buffer bound, so the audit reads that buffer and not the screen. 847 presets are affected, among them 30 of the 105 with a flash rating.

The 23 of those 30 that were not already rated `high` were measured again on the screen itself, at 60 fps. Six that the catalog rates `none` are over the limit of three flashes a second:

| Preset | Flashes a second | Red flashes a second |
| --- | --- | --- |
| `goody-acid-angel-revisitation` | 20 | 0 |
| `flexi-kaleidoscope-template-commented-composite-shader` | 15 | 0 |
| `hexcollie-flexi-orb-eo-s-n-danone-pineal-massage-5-minute-composite-quickshot` | 13 | 0 |
| `luxxx-hurty-soul-i` | 10 | 27 |
| `27-super-goats-have-you-ever-been-knocked-out-before-sunshine` | 4 | 0 |
| `geiss-hyperion-lsb-mix` | 0 | 6 |

Those ratings are not corrected yet, and the public feed (`/milkdrop-presets/flash-ratings.json`) carries them. Until they are, stream mode, which shows only presets rated `none` or `low`, can play these six, and Reduce flashing does not hide them.
