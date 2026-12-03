/**
 * Protocol templates for the seven hypotheses in #1793 and
 * `docs/SENSORY_ACCESSIBILITY.md`.
 *
 * A template turns a ready stimulus set into a protocol. It checks that the
 * set fits its design (the conditions it needs, the properties it must hold
 * matched) and lays out trials, questions and consent text. It never decides
 * what a stimulus is: the set's conditions say which level each stimulus is
 * at, and the perceptual lab's measurements say whether they match.
 *
 * Questions describe the experience ("How comfortable was that?"), never
 * symptoms, and no template asks about time spent.
 */

import type { PerceptualDimension } from '../core/perceptual-metrics.ts';
import {
  type ProtocolQuestion,
  type ProtocolTrial,
  parseResearchProtocol,
  type ResearchProtocol,
} from './research-protocol.ts';
import { type StimulusSet, stimulusSetId } from './stimulus-record.ts';

export type HypothesisId = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'h7';

export interface ProtocolTemplate {
  id: HypothesisId;
  hypothesis: string;
  manipulated: string;
  /** Dimensions the set must hold matched across its conditions. */
  held: PerceptualDimension[];
  /** What the set's conditions must look like, in plain words. */
  design: string;
}

const COMFORT: ProtocolQuestion = {
  id: 'comfort',
  kind: 'scale',
  prompt: 'How comfortable was that?',
  low: 'Not at all',
  high: 'Very',
  points: 7,
  timing: 'after',
};
const EFFORT: ProtocolQuestion = {
  id: 'effort',
  kind: 'scale',
  prompt: 'How much effort did it take to settle into it?',
  low: 'None',
  high: 'A lot',
  points: 7,
  timing: 'after',
};
const FREEDOM: ProtocolQuestion = {
  id: 'freedom',
  kind: 'scale',
  prompt: 'How free did you feel to look away or stop?',
  low: 'Not free',
  high: 'Completely free',
  points: 7,
  timing: 'after',
};
const AGAIN: ProtocolQuestion = {
  id: 'again',
  kind: 'scale',
  prompt: 'Would you like to see it again?',
  low: 'No',
  high: 'Yes',
  points: 5,
  timing: 'after',
};
const ABSORBED: ProtocolQuestion = {
  id: 'absorbed',
  kind: 'scale',
  prompt: 'How absorbed are you right now?',
  low: 'Not at all',
  high: 'Completely',
  points: 5,
  timing: 'during',
};

export const PROTOCOL_TEMPLATES: readonly ProtocolTemplate[] = [
  {
    id: 'h1',
    hypothesis:
      'Structured novelty is more comfortable than unpredictable novelty.',
    manipulated: 'Phase drift versus stochastic jumps',
    held: ['flowMagnitude', 'meanLuminance'],
    design:
      'Two conditions from one base experience, at levels phase-drift and stochastic-jump.',
  },
  {
    id: 'h2',
    hypothesis:
      'Sensory richness and motion intensity have independent effects.',
    manipulated: 'Spatial complexity and temporal velocity, crossed',
    held: ['meanLuminance'],
    design:
      'At least four conditions whose levels are detail/speed pairs, such as low/slow, with every pairing present.',
  },
  {
    id: 'h3',
    hypothesis: 'Control itself contributes to comfort.',
    manipulated: 'Self-controlled versus externally controlled',
    held: [],
    design:
      'Two conditions, self and external, presenting the same stimuli. External trials replay the self trials’ inputs.',
  },
  {
    id: 'h4',
    hypothesis:
      'Optical phenomena differ from geometric phenomena in experienced restoration.',
    manipulated: 'Stimulus family',
    held: ['meanLuminance', 'flowMagnitude'],
    design: 'Two conditions, at levels optical and geometric.',
  },
  {
    id: 'h5',
    hypothesis: 'Familiar configurations reduce regulatory effort.',
    manipulated: 'Familiar versus novel configuration',
    held: ['meanLuminance', 'flowMagnitude'],
    design:
      "Two conditions, at levels familiar (from the participant's own saved configurations) and novel.",
  },
  {
    id: 'h6',
    hypothesis: 'Some people prefer high complexity with low semantic demand.',
    manipulated: 'Detail density, with and without a light task',
    held: ['meanLuminance', 'flowMagnitude'],
    design:
      'At least two conditions of differing detail. Each stimulus is shown once with the task and once without.',
  },
  {
    id: 'h7',
    hypothesis: 'Absorption and restoration are dissociable.',
    manipulated: 'When the question is asked',
    held: [],
    design:
      'Any ready set. Absorption is asked during each stimulus and comfort afterwards, for separate analysis.',
  },
];

export function findProtocolTemplate(id: string): ProtocolTemplate | null {
  return PROTOCOL_TEMPLATES.find((t) => t.id === id) ?? null;
}

export interface TemplateOptions {
  /** Protocol id. */
  id: string;
  exposureMs: number;
  /** Rotates trial order, to counterbalance across participants. */
  rotation?: number;
  /** H6 only: the light task, in plain words. */
  task?: string;
}

export type TemplateResult =
  | { ok: true; protocol: ResearchProtocol }
  | { ok: false; problems: string[] };

const distinct = (items: string[]) =>
  items.filter((item, i) => items.indexOf(item) === i);

function levelsOf(set: StimulusSet): string[] {
  return set.conditions.map((c) => c.level);
}

/** Problems with using `set` for `template`'s design, in plain words. */
function checkDesign(template: ProtocolTemplate, set: StimulusSet): string[] {
  const problems: string[] = [];
  for (const dimension of template.held) {
    if (!set.matched.some((m) => m.dimension === dimension)) {
      problems.push(`The set must hold ${dimension} matched.`);
    }
  }
  const levels = levelsOf(set);
  const needLevels = (wanted: string[]) => {
    const have = [...levels].sort().join(', ');
    if (have !== [...wanted].sort().join(', ')) {
      problems.push(
        `The set's condition levels must be ${wanted.join(' and ')}; they are ${levels.join(' and ')}.`,
      );
    }
  };
  switch (template.id) {
    case 'h1':
      needLevels(['phase-drift', 'stochastic-jump']);
      break;
    case 'h2': {
      const pairs = levels.map((level) => level.split('/'));
      if (pairs.some((p) => p.length !== 2 || !p[0] || !p[1])) {
        problems.push('Each condition level must be a detail/speed pair.');
        break;
      }
      const details = distinct(pairs.map((p) => p[0] ?? ''));
      const speeds = distinct(pairs.map((p) => p[1] ?? ''));
      if (details.length < 2 || speeds.length < 2) {
        problems.push(
          'The set needs at least two detail levels and two speeds.',
        );
      }
      for (const detail of details) {
        for (const speed of speeds) {
          if (!levels.includes(`${detail}/${speed}`)) {
            problems.push(`The set has no ${detail}/${speed} condition.`);
          }
        }
      }
      break;
    }
    case 'h3': {
      needLevels(['self', 'external']);
      const self = set.conditions.find((c) => c.level === 'self');
      const external = set.conditions.find((c) => c.level === 'external');
      if (
        self &&
        external &&
        [...self.stimuli].sort().join() !== [...external.stimuli].sort().join()
      ) {
        problems.push(
          'The self and external conditions must present the same stimuli.',
        );
      }
      break;
    }
    case 'h4':
      needLevels(['optical', 'geometric']);
      break;
    case 'h5':
      needLevels(['familiar', 'novel']);
      break;
    case 'h6':
    case 'h7':
      break;
  }
  return problems;
}

function rotate<T>(items: T[], by: number): T[] {
  if (items.length === 0) return items;
  const n = ((by % items.length) + items.length) % items.length;
  return [...items.slice(n), ...items.slice(0, n)];
}

/** One trial per stimulus, interleaving conditions so none comes in a block. */
function interleaved(set: StimulusSet, rotation: number) {
  const queues = rotate(set.conditions, rotation).map((c) => ({
    condition: c.id,
    stimuli: [...c.stimuli],
  }));
  const out: Array<{ condition: string; stimulus: string }> = [];
  while (queues.some((q) => q.stimuli.length > 0)) {
    for (const queue of queues) {
      const stimulus = queue.stimuli.shift();
      if (stimulus) out.push({ condition: queue.condition, stimulus });
    }
  }
  return out;
}

function trialsFor(
  template: ProtocolTemplate,
  set: StimulusSet,
  options: TemplateOptions,
): ProtocolTrial[] {
  const rotation = options.rotation ?? 0;
  if (template.id === 'h3') {
    const self = set.conditions.find((c) => c.level === 'self');
    const external = set.conditions.find((c) => c.level === 'external');
    if (!self || !external) return [];
    // Every self trial first, then each replayed, so each external trial
    // follows the self trial whose inputs it replays.
    const order = rotate(self.stimuli, rotation);
    return [
      ...order.map((stimulus, i) => ({
        id: `self-${i + 1}`,
        condition: self.id,
        stimuli: [stimulus],
        control: 'self' as const,
      })),
      ...order.map((stimulus, i) => ({
        id: `external-${i + 1}`,
        condition: external.id,
        stimuli: [stimulus],
        control: 'external' as const,
        yokedFrom: `self-${i + 1}`,
      })),
    ];
  }
  const base = interleaved(set, rotation);
  if (template.id === 'h6') {
    const task = options.task ?? 'Count the times the colour shifts.';
    return base.flatMap(({ condition, stimulus }, i) => {
      const withTask: ProtocolTrial = {
        id: `t${i + 1}-task`,
        condition,
        stimuli: [stimulus],
        control: 'self',
        task,
      };
      const free: ProtocolTrial = {
        id: `t${i + 1}-free`,
        condition,
        stimuli: [stimulus],
        control: 'self',
      };
      return (i + rotation) % 2 === 0 ? [withTask, free] : [free, withTask];
    });
  }
  return base.map(({ condition, stimulus }, i) => ({
    id: `t${i + 1}`,
    condition,
    stimuli: [stimulus],
    control: 'self' as const,
  }));
}

function questionsFor(template: ProtocolTemplate): ProtocolQuestion[] {
  switch (template.id) {
    case 'h3':
      return [COMFORT, FREEDOM];
    case 'h5':
      return [EFFORT, COMFORT];
    case 'h7':
      return [ABSORBED, COMFORT];
    default:
      return [COMFORT, AGAIN];
  }
}

/**
 * The protocol for `template` over `set`, or the reasons the set doesn't fit
 * its design. The result is checked by the same strict parser as any
 * protocol, so a template can't produce what a hand-written one couldn't.
 */
export function buildProtocolFromTemplate(
  template: ProtocolTemplate,
  set: StimulusSet,
  options: TemplateOptions,
): TemplateResult {
  const problems = checkDesign(template, set);
  if (problems.length > 0) return { ok: false, problems };
  const trials = trialsFor(template, set, options);
  const recorded = [
    'Your answer to each question, and when you gave it',
    'Which trials you skipped, and when you stopped',
    'How long each scene played',
  ];
  const consent: Record<string, unknown> = {
    // The hypothesis stays out of consent: it would tell the participant
    // what answer is expected, and could read as a promised benefit.
    purpose: `How scenes that differ in one way feel to watch. The way they differ: ${template.manipulated.toLowerCase()}.`,
    recorded,
  };
  if (template.id === 'h3') {
    consent.unresponsiveTrials =
      "Some scenes replay your own earlier inputs, so they won't respond to what you do. The end of the study says which.";
  }
  if (template.id === 'h6') {
    recorded.push('Which scenes came with a small task');
  }
  const parsed = parseResearchProtocol({
    version: 1,
    id: options.id,
    title: `${template.id.toUpperCase()}: ${template.manipulated}`,
    setId: stimulusSetId(set),
    consent,
    exposureMs: options.exposureMs,
    questions: questionsFor(template),
    trials,
  });
  return parsed.ok
    ? { ok: true, protocol: parsed.protocol }
    : { ok: false, problems: parsed.errors };
}
