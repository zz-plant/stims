# Changelog

## Unreleased

The eight pins the audit overturned are settled. Four are corrected to what MilkDrop 2's ns-eel2 does, so an implementation that passed 0.1.x may fail them; the rest pin this platform's guards or projectM-family functions and are now tagged as extensions. Ids are unchanged.
- `operators-logical/equality-operator-is-exact`: `==` uses the close factor, like `equal()` (ns-eel2 lowers it to `_equal`). `(0.1 + 0.2) == 0.3` is now 1, and the case also asserts `1 == 1.1` is 0 and `!=` is the negation. Previously pinned exact equality.
- `functions-utility/int-truncates-toward-zero` and `floor-int-ceil-differ`: `int()` is an alias of `floor()` in ns-eel2, so `int(-3.7)` is -4 and `int(-3.2)` is -4. Previously pinned truncation.
- `functions-math/sqrt-negative-is-zero`: `sqrt(-4)` is 2 (`fabs; fsqrt`). Previously 0.
- `buffers/negative-index-write-dropped`: ns-eel2 adds 1e-5 to a buffer index before truncating, so a write to `megabuf(-1)` lands in slot 0; a write to `megabuf(-2)` is still dropped. `negative-index-reads-zero` now reads `megabuf(-2)`, since -1 is no longer a miss.
- `operators-arithmetic/mod-fn-is-float`: `mod()` is the `%` operator spelled as a function, so `mod(7.5, 2)` is 1. Butterchurn's converter writes `%` that way, and every `mod()` in its presets comes from there. `fmod()` is still the float remainder. Previously both were.
- New case `variables/dollar-constants`: `$pi`, `$e` and `$phi` are constants expanded before compiling, case-insensitively, with ns-eel2's nine-digit `$e` (2.71828183) and `$phi` (1.61803399). 83 cases.
- New optional case field `scope`: `ns-eel2` (the default) or `extension`, in `schema.json`, the loader types, and the CLI (`validate` checks it, `cases` tags it, `sections` counts it). New loader functions `nsEel2Cases()` and `extensionCases()`. 21 cases are tagged `extension`: `pow-overflow-clamps`, `exp-overflow-clamps-at-store`, `log-zero-is-zero`, `nonfinite-clamped-at-store`, `pi-and-e-default`, `pi-and-e-overwritable` and `mod-fn-is-float`, plus the functions ns-eel2 does not register (`mod-fn-by-zero`, `frac`, `clamp` ×3, variadic `min`/`max`, `mix`/`lerp`, `step`, `smoothstep` ×2, `rand()` with no argument, `randint`) and the two-argument `while` cases. Their notes say what ns-eel2 does instead.
- The README's rules, open questions and section descriptions follow; the audit records the closure.

Earlier in this release: the three provisional cases are resolved against the ns-eel2 source that MilkDrop 2 ships (`WACUP/vis_milk2`, `ns-eel2/`) and against modern EEL2 (`justinfrankel/WDL`); `docs/ns-eel2-source-audit.md` holds the citations. Every case is now `pinned` and the README's "Open questions" section is empty. Ids are unchanged; two expected values are not, so an implementation that passed 0.1.x may fail two cases:

- `control-flow/while-condition-is-exact-zero`: a `while()` condition uses the close factor like every other boolean context (`nseel_asm_repeatwhile` compares `|cond|` against `g_closefact`). `n = 1e-6; while(n, n = 0; x = 1)` leaves `x` at 0 and `n` at 1e-6. Previously pinned the exact-zero reading (`x = 1`, `n = 0`).
- `operators-arithmetic/precedence-unary-minus-over-pow`: `-2 ^ 2` is `-(2^2) = -4`, the ns-eel2 reading (its preprocessor rewrites it to `-pow(2,2)`). Modern EEL2 gives +4; the note says so. Previously pinned +4. The case also asserts `(-2) ^ 2 = 4`.
- `operators-arithmetic/pow-left-associative`: promoted to `pinned` with the citations; 64 stays.
- The `control-flow` section description now says the two-argument `while(cond, body)` form is a dialect extension shared with projectM and Butterchurn, not ns-eel2 syntax.
- Each corrected note now cites the deciding source lines at a resolvable commit, and the audit's commit hash, which was missing a digit, is fixed. The audit also records two gaps: the exact `1e-5` boundary and the WGSL generator's missing loop lowering.
- Tests: the corpus test asserts there is no provisional case left; the harness test exercises the provisional rule on a synthetic case.

## 0.1.1 (2026-10-28)

Documentation only; no code changes.

- docs: README reflects the published package. It leads with the install command, moves the clone-and-build steps under Development, links the corpus browser, and uses absolute links that resolve on npm and on the mirror.
- docs: the corpus came from Stims' `spec/eel-conformance/`, not from `milkdrop-toolchain`, and Stims runs it against three CPU tiers, not against the toolchain's WGSL generator.

## 0.1.0 (2026-10-07)

First release as a package, extracted from `spec/eel-conformance/` in
[zz-plant/stims](https://github.com/zz-plant/stims).

- 82 cases in 9 sections, 3 of them provisional, unchanged from the Stims
  corpus.
- `schema.json`, unchanged.
- TypeScript loader (`loadEelConformanceCases`, `loadEelCaseGroups`,
  `pinnedCases`, `provisionalCases`) and the specification constants.
- New: `runConformance(runner)` harness that seeds, executes and compares per
  the runner contract, with `formatReport` and `conforms`.
- New: `eel-conformance` CLI (`sections`, `cases`, `show`, `validate`, `where`).
