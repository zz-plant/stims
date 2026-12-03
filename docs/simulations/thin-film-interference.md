---
phenomenon: thin-film interference
experience: Opalescent Matter
status: needs-attempt
preset: none
presetHash: none
webgpuAttempt: no
limit: geometry
evidence: none
---

# Thin-film interference: admission record

## 1. Target

Opalescent Matter, a planned experience that isn't built yet: colour that comes from film thickness and viewing angle, like a soap bubble or oil on water, shifting smoothly as the surface turns and deforms. Its controls aren't declared yet. They will come from the experience when it is written.

## 2. Attempt

None yet. Admission needs a real `.milk` attempt first. The open question for that attempt is whether a comp shader can approximate thin-film colour well enough for slow motion, using a screen-space thickness field and a faked normal.

## 3. Measured shortfall

Not measured. There is no attempt to measure.

## 4. Why it is structural

Suspected, not shown. Thin-film colour depends on the angle between the view and a surface normal, and on the film's thickness at each point. The feedback pipeline has no true surfaces or depth ([REFERENCE_EXPERIENCES.md](../REFERENCE_EXPERIENCES.md), capability gaps), so a preset has to fake both. Whether the fake holds up under slow rotation is the question the attempt should answer.

## 5. Native cost

Not estimated. No simulation is proposed until sections 3 and 4 are shown.

## Decision

Open. Waits on a `.milk` attempt of Opalescent Matter.
