/**
 * The participant's export of one study (#1793, part 3).
 *
 * The export is what a researcher receives, and only when the participant
 * saves it. It holds records, never media:
 *
 * - one versioned JSONL file of the session: the study header, each trial
 *   with its condition, level and answers (times relative to stimulus
 *   onset), each comfort-control event, and the matched properties with
 *   their measured values;
 * - the stimulus set itself, so every stimulus can be re-rendered from its
 *   record instead of shipped as video;
 * - a schema file describing each line type.
 *
 * It carries no audio, no frames, no account or device identifiers and no
 * clock time beyond the day of consent. The only person-level field is the
 * random participant code. Environment is limited to two coarse fields the
 * caller must choose from fixed values.
 *
 * `buildStudyExport` makes the files' exact text once. The preview shows
 * that text and the save writes `exportFileBytes` of the same text, so what
 * the participant saw is what is saved, byte for byte.
 */

import type {
  ResearchProtocol,
  ResearchSessionData,
} from './research-protocol.ts';
import type { ResearchStore } from './research-store.ts';
import {
  canonicalJson,
  checkStimulusSetReadiness,
  type StimulusSet,
  stimulusSetId,
} from './stimulus-record.ts';

export const RESEARCH_EXPORT_VERSION = 1;

/** Coarse environment, each field from a fixed list and nothing finer. */
export interface ExportEnvironment {
  device: 'phone' | 'tablet' | 'desktop' | 'unknown';
  orientation: 'portrait' | 'landscape' | 'square' | 'unknown';
}

const DEVICES: readonly ExportEnvironment['device'][] = [
  'phone',
  'tablet',
  'desktop',
  'unknown',
];
const ORIENTATIONS: readonly ExportEnvironment['orientation'][] = [
  'portrait',
  'landscape',
  'square',
  'unknown',
];

export interface ExportFile {
  name: string;
  /** The exact text that the preview shows and the save writes. */
  text: string;
}

export interface StudyExport {
  files: ExportFile[];
}

/** What each JSONL line holds, for analysis without Stims installed. */
export const RESEARCH_EXPORT_SCHEMA = {
  format: 'stims-study-export',
  version: RESEARCH_EXPORT_VERSION,
  encoding: 'One JSON object per line. The first line is the study.',
  lines: {
    study: {
      protocol: 'Protocol id.',
      set: 'Content id of the stimulus set file alongside.',
      participant: 'Random code made on the device for this study only.',
      consentedOn: 'Day of consent, YYYY-MM-DD, UTC.',
      ended: 'completed, stopped, or null if the export was made mid-session.',
      manipulated: 'The variable the conditions differ in.',
      environment: 'device and orientation, each a coarse category.',
    },
    trial: {
      order: 'Position in presentation order, from 1.',
      trial: 'Protocol trial id.',
      condition: 'Condition id.',
      level: "The condition's level of the manipulated variable.",
      stimuli: 'Ids of stimulus records in the set file.',
      control: 'self, external (replayed inputs) or none.',
      yokedFrom: 'For an external trial, the trial whose inputs it replayed.',
      task: 'The light concurrent task shown with the trial, or null.',
      status:
        'complete, skipped or stopped. Only complete trials are answered in full.',
      responses: 'question, value and atMs since stimulus onset.',
      exposedMs:
        'How long the stimulus played. Context only, never an outcome.',
    },
    comfort: {
      control: 'freeze, brightness-ceiling, motion-scale or reduce-flashing.',
      value: 'On/off, or a share from 0 to 1.',
      trial: 'Trial id, or null between trials.',
      atMs: 'Milliseconds since stimulus onset, or since consent between trials.',
    },
    matched: {
      dimension: 'A perceptual dimension every condition shares.',
      tolerance: 'absolute or relative, with its value.',
      byCondition: 'Mean measured value per condition, or null if unmeasured.',
      withinTolerance: 'Whether the conditions match within the tolerance.',
    },
  },
} as const;

export type ExportResult =
  | { ok: true; export: StudyExport }
  | { ok: false; problem: string };

function coarse(environment: ExportEnvironment): ExportEnvironment {
  return {
    device: DEVICES.includes(environment.device)
      ? environment.device
      : 'unknown',
    orientation: ORIENTATIONS.includes(environment.orientation)
      ? environment.orientation
      : 'unknown',
  };
}

/**
 * Builds the export of `data`, or says why it can't: data from another
 * protocol or set.
 */
export function buildStudyExport(options: {
  protocol: ResearchProtocol;
  set: StimulusSet;
  data: ResearchSessionData;
  environment: ExportEnvironment;
}): ExportResult {
  const { protocol, set, data } = options;
  const setId = stimulusSetId(set);
  if (data.protocol !== protocol.id || data.set !== protocol.setId) {
    return { ok: false, problem: 'This data is from another study.' };
  }
  if (setId !== protocol.setId) {
    return {
      ok: false,
      problem: 'The stimulus set has changed since this study ran.',
    };
  }

  const lines: unknown[] = [
    {
      type: 'study',
      version: RESEARCH_EXPORT_VERSION,
      protocol: protocol.id,
      set: setId,
      participant: data.participant,
      consentedOn: data.consentedAt.slice(0, 10),
      ended: data.ended,
      manipulated: set.manipulated,
      environment: coarse(options.environment),
    },
  ];
  data.trials.forEach((result, index) => {
    const trial = protocol.trials.find((t) => t.id === result.trial);
    lines.push({
      type: 'trial',
      order: index + 1,
      trial: result.trial,
      condition: result.condition,
      level:
        set.conditions.find((c) => c.id === result.condition)?.level ?? null,
      stimuli: result.stimuli,
      control: result.control,
      yokedFrom: trial?.yokedFrom ?? null,
      task: trial?.task ?? null,
      status: result.status,
      responses: result.responses.map((r) => ({
        question: r.question,
        value: r.value,
        atMs: r.atMs,
      })),
      exposedMs: result.exposedMs,
    });
  });
  for (const event of data.comfort) {
    lines.push({
      type: 'comfort',
      control: event.control,
      value: event.value,
      trial: event.trial,
      atMs: event.atMs,
    });
  }
  for (const matched of checkStimulusSetReadiness(set).matched) {
    lines.push({
      type: 'matched',
      dimension: matched.dimension,
      tolerance: matched.tolerance,
      byCondition: matched.byCondition,
      withinTolerance: matched.withinTolerance,
    });
  }

  const session = `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
  return {
    ok: true,
    export: {
      files: [
        { name: `${protocol.id}-${data.participant}.jsonl`, text: session },
        { name: `${setId}.json`, text: `${canonicalJson(set)}\n` },
        {
          name: `stims-study-export-v${RESEARCH_EXPORT_VERSION}.schema.json`,
          text: `${JSON.stringify(RESEARCH_EXPORT_SCHEMA, null, 2)}\n`,
        },
      ],
    },
  };
}

/** The bytes the save writes: exactly the previewed text, as UTF-8. */
export function exportFileBytes(file: ExportFile): Uint8Array {
  return new TextEncoder().encode(file.text);
}

/**
 * Removes every response, record and derived value this device holds for a
 * study. An export the participant already saved is theirs and isn't touched.
 */
export function deleteStudyData(store: ResearchStore, studyId: string): void {
  store.deleteStudy(studyId);
}
