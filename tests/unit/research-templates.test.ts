/**
 * The H1 to H7 templates (#1793): each fits only its own design, and each
 * runs end to end against a scripted participant into an export that names
 * the manipulated variable and the matched properties as measured.
 */
import { describe, expect, test } from 'bun:test';
import type { PerceptualDimension } from '../../src/js/core/perceptual-metrics.ts';
import {
  buildStudyExport,
  RESEARCH_EXPORT_SCHEMA,
} from '../../src/js/milkdrop/research-export.ts';
import {
  type ResearchProtocol,
  type ResearchSession,
  startResearchSession,
} from '../../src/js/milkdrop/research-protocol.ts';
import { createResearchStore } from '../../src/js/milkdrop/research-store.ts';
import {
  buildProtocolFromTemplate,
  findProtocolTemplate,
  type HypothesisId,
  PROTOCOL_TEMPLATES,
} from '../../src/js/milkdrop/research-templates.ts';
import type { StimulusSet } from '../../src/js/milkdrop/stimulus-record.ts';
import { designedStimulusSet } from '../stimulus-fixtures.ts';

const DESIGNS: Record<
  HypothesisId,
  { levels: string[]; shared?: boolean; trials: number }
> = {
  h1: { levels: ['phase-drift', 'stochastic-jump'], trials: 2 },
  h2: { levels: ['low/slow', 'low/fast', 'high/slow', 'high/fast'], trials: 4 },
  h3: { levels: ['self', 'external'], shared: true, trials: 2 },
  h4: { levels: ['optical', 'geometric'], trials: 2 },
  h5: { levels: ['familiar', 'novel'], trials: 2 },
  h6: { levels: ['sparse', 'dense'], trials: 4 },
  h7: { levels: ['first', 'second'], trials: 2 },
};

function setFor(id: HypothesisId): StimulusSet {
  const template = findProtocolTemplate(id);
  if (!template) throw new Error(`no template ${id}`);
  const design = DESIGNS[id];
  const matched: PerceptualDimension[] =
    template.held.length > 0 ? template.held : ['meanLuminance'];
  return designedStimulusSet(design.levels, matched, {
    shared: design.shared,
    manipulated: template.manipulated,
  });
}

/** Answers every question in the middle of its scale, and never stops early. */
function scriptedParticipant(
  session: ResearchSession,
  protocol: ResearchProtocol,
) {
  let clock = 0;
  session.consent(true);
  for (let guard = 0; guard < 100; guard += 1) {
    const screen = session.screen();
    if (screen.kind === 'debrief') {
      session.finish();
      return;
    }
    if (screen.kind === 'presenting') {
      if (screen.question !== null) {
        session.answer(3);
      } else {
        clock += protocol.exposureMs;
        session.exposureEnded();
      }
      continue;
    }
    if (screen.kind === 'question') {
      session.answer(3);
      continue;
    }
    throw new Error(`unexpected screen ${screen.kind} at ${clock}`);
  }
  throw new Error('the session never reached its debrief');
}

describe('protocol templates', () => {
  test('there is one template per hypothesis, H1 to H7', () => {
    expect(PROTOCOL_TEMPLATES.map((t) => t.id)).toEqual([
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'h7',
    ]);
  });

  for (const template of PROTOCOL_TEMPLATES) {
    test(`${template.id.toUpperCase()} runs end to end into an export with what it manipulated and held`, () => {
      const set = setFor(template.id);
      const built = buildProtocolFromTemplate(template, set, {
        id: `${template.id}-pilot`,
        exposureMs: 30_000,
      });
      if (!built.ok) throw new Error(built.problems.join('\n'));
      const { protocol } = built;
      expect(protocol.trials.length).toBe(DESIGNS[template.id].trials);

      const started = startResearchSession({
        protocol,
        set,
        store: createResearchStore(null),
        now: () => 0,
        randomBytes: (bytes) => bytes.fill(9),
      });
      if (!started.ok) throw new Error(started.problems.join('\n'));
      scriptedParticipant(started.session, protocol);
      const data = started.session.data();
      if (!data) throw new Error('no data');
      expect(data.ended).toBe('completed');
      expect(data.trials.every((t) => t.status === 'complete')).toBe(true);

      const exported = buildStudyExport({
        protocol,
        set,
        data,
        environment: { device: 'desktop', orientation: 'landscape' },
      });
      if (!exported.ok) throw new Error(exported.problem);
      const rows = (exported.export.files[0]?.text ?? '')
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(rows[0]?.manipulated).toBe(template.manipulated);
      const matched = rows.filter((r) => r.type === 'matched');
      expect(matched.map((r) => r.dimension)).toEqual(
        set.matched.map((m) => m.dimension),
      );
      for (const row of matched) {
        const values = Object.values(
          row.byCondition as Record<string, unknown>,
        );
        expect(values.length).toBe(set.conditions.length);
        for (const value of values) expect(typeof value).toBe('number');
        expect(row.withinTolerance).toBe(true);
      }
      const trials = rows.filter((r) => r.type === 'trial');
      expect(trials.length).toBe(protocol.trials.length);
      for (const trial of trials) {
        expect(Object.keys(trial).sort()).toEqual(
          ['type', ...Object.keys(RESEARCH_EXPORT_SCHEMA.lines.trial)].sort(),
        );
      }
    });

    test(`${template.id.toUpperCase()} consent states no hypothesis and promises nothing`, () => {
      const built = buildProtocolFromTemplate(template, setFor(template.id), {
        id: 'consent-check',
        exposureMs: 30_000,
      });
      if (!built.ok) throw new Error(built.problems.join('\n'));
      const consent = JSON.stringify(built.protocol.consent);
      expect(consent).not.toContain(template.hypothesis);
      expect(consent).not.toMatch(/help|benefit|improve|therap|reduce/iu);
    });
  }

  test('a set that fits another design is refused, with the reason', () => {
    const h1 = findProtocolTemplate('h1');
    if (!h1) throw new Error('no h1');
    const built = buildProtocolFromTemplate(h1, setFor('h4'), {
      id: 'wrong',
      exposureMs: 30_000,
    });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.problems[0]).toContain('phase-drift');
  });

  test('a set that does not hold the template’s properties matched is refused', () => {
    const h1 = findProtocolTemplate('h1');
    if (!h1) throw new Error('no h1');
    const set = designedStimulusSet(
      ['phase-drift', 'stochastic-jump'],
      ['meanLuminance'],
    );
    const built = buildProtocolFromTemplate(h1, set, {
      id: 'unmatched',
      exposureMs: 30_000,
    });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.problems.join(' ')).toContain('flowMagnitude');
  });

  test('H2 needs every detail and speed pairing', () => {
    const h2 = findProtocolTemplate('h2');
    if (!h2) throw new Error('no h2');
    const set = designedStimulusSet(
      ['low/slow', 'low/fast', 'high/slow'],
      ['meanLuminance'],
    );
    const built = buildProtocolFromTemplate(h2, set, {
      id: 'partial',
      exposureMs: 30_000,
    });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.problems.join(' ')).toContain('high/fast');
  });

  test('H3 replays each self trial after it, and says so at consent', () => {
    const h3 = findProtocolTemplate('h3');
    if (!h3) throw new Error('no h3');
    const built = buildProtocolFromTemplate(h3, setFor('h3'), {
      id: 'yoked',
      exposureMs: 30_000,
    });
    if (!built.ok) throw new Error(built.problems.join('\n'));
    expect(
      built.protocol.trials.map((t) => [t.id, t.control, t.yokedFrom]),
    ).toEqual([
      ['self-1', 'self', undefined],
      ['external-1', 'external', 'self-1'],
    ]);
    expect(built.protocol.consent.unresponsiveTrials).toContain('replay');
  });

  test('H6 shows each stimulus with and without the task, alternating order', () => {
    const h6 = findProtocolTemplate('h6');
    if (!h6) throw new Error('no h6');
    const built = buildProtocolFromTemplate(h6, setFor('h6'), {
      id: 'task',
      exposureMs: 30_000,
      task: 'Count the colour shifts.',
    });
    if (!built.ok) throw new Error(built.problems.join('\n'));
    expect(built.protocol.trials.map((t) => t.task ?? null)).toEqual([
      'Count the colour shifts.',
      null,
      null,
      'Count the colour shifts.',
    ]);
  });

  test('rotation changes the order, so participants can be counterbalanced', () => {
    const h1 = findProtocolTemplate('h1');
    if (!h1) throw new Error('no h1');
    const set = setFor('h1');
    const order = (rotation: number) => {
      const built = buildProtocolFromTemplate(h1, set, {
        id: 'order',
        exposureMs: 30_000,
        rotation,
      });
      if (!built.ok) throw new Error(built.problems.join('\n'));
      return built.protocol.trials.map((t) => t.condition);
    };
    expect(order(0)).toEqual(['c1', 'c2']);
    expect(order(1)).toEqual(['c2', 'c1']);
  });

  test('H7 asks absorption during the stimulus and comfort after it', () => {
    const h7 = findProtocolTemplate('h7');
    if (!h7) throw new Error('no h7');
    const built = buildProtocolFromTemplate(h7, setFor('h7'), {
      id: 'timing',
      exposureMs: 30_000,
    });
    if (!built.ok) throw new Error(built.problems.join('\n'));
    expect(built.protocol.questions.map((q) => [q.id, q.timing])).toEqual([
      ['absorbed', 'during'],
      ['comfort', 'after'],
    ]);
  });
});
