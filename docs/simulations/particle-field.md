---
phenomenon: particle fields
experience: Field Lines
status: needs-attempt
preset: none
presetHash: none
webgpuAttempt: no
limit: agents
evidence: none
---

# Particle fields: admission record

## 1. Target

Field Lines, a planned experience that isn't built yet: tens of thousands of particles flowing along a slowly changing field, each with its own position and age. Its controls aren't declared yet.

## 2. Attempt

None yet. [The reference doc](../REFERENCE_EXPERIENCES.md) says Field Lines should be tried first with custom waves and the existing particle field renderer, and that attempt has to come before this record can move.

## 3. Measured shortfall

Not measured. There is no attempt to measure.

## 4. Why it is structural

Suspected, not shown. Per-point wave code covers four waves of 512 points, 2,048 evaluations a frame, and the points keep no state of their own between frames. A field of tens of thousands of particles, each remembering where it is, is past that by an order of magnitude. The existing particle field renderer may already cover part of it, which is why it should be tried first.

## 5. Native cost

Not estimated. No simulation is proposed until sections 3 and 4 are shown.

## Decision

Open. Waits on a Field Lines attempt with custom waves and the existing particle field renderer.
