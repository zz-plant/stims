import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fnv1a } from '../../src/js/milkdrop/trace-capture.ts';

// Admission records for native simulations (#1792). A native simulation is
// added only when its record shows a measured, structural shortfall in the
// preset path, so the records are checked like code: a record that claims
// admission without evidence, or that cites a preset that has since changed,
// fails here instead of in review.

const RECORDS_DIR = join(import.meta.dir, '../../docs/simulations');
const PRESETS_DIR = join(import.meta.dir, '../../public/milkdrop-presets');
const REPO_ROOT = join(import.meta.dir, '../..');

const NOT_RECORDS = new Set(['README.md', 'TEMPLATE.md']);
const STATUSES = new Set([
  'needs-attempt',
  'needs-measurement',
  'admitted',
  'closed',
]);
const LIMITS = new Set([
  'state',
  'agents',
  'scatter',
  'geometry',
  'precision',
  'cost',
  'none',
  'unknown',
]);
const WEBGPU_ATTEMPT = new Set(['yes', 'unverified', 'no']);
const KEYS = [
  'phenomenon',
  'experience',
  'status',
  'preset',
  'presetHash',
  'webgpuAttempt',
  'limit',
  'evidence',
] as const;
const SECTIONS = [
  '## 1. Target',
  '## 2. Attempt',
  '## 3. Measured shortfall',
  '## 4. Why it is structural',
  '## 5. Native cost',
  '## Decision',
];

type RecordFields = Record<(typeof KEYS)[number], string>;

interface AdmissionRecord {
  file: string;
  fields: RecordFields;
  body: string;
}

function parseRecord(file: string, text: string): AdmissionRecord {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${file}: missing the --- header block`);
  const fields: Partial<RecordFields> = {};
  for (const line of (match[1] as string).split('\n')) {
    const separator = line.indexOf(':');
    if (separator < 0) throw new Error(`${file}: bad header line "${line}"`);
    const key = line.slice(0, separator).trim();
    if (!(KEYS as readonly string[]).includes(key)) {
      throw new Error(`${file}: unknown header key "${key}"`);
    }
    fields[key as keyof RecordFields] = line.slice(separator + 1).trim();
  }
  for (const key of KEYS) {
    if (!fields[key]) throw new Error(`${file}: missing header key "${key}"`);
  }
  return { file, fields: fields as RecordFields, body: match[2] as string };
}

function section(record: AdmissionRecord, heading: string): string {
  const start = record.body.indexOf(`${heading}\n`);
  if (start < 0) return '';
  const rest = record.body.slice(start + heading.length + 1);
  const next = rest.search(/^## /m);
  return (next < 0 ? rest : rest.slice(0, next)).trim();
}

function presetHashNow(presetId: string): string | null {
  const path = join(PRESETS_DIR, `${presetId}.milk`);
  return existsSync(path) ? fnv1a(readFileSync(path, 'utf8')) : null;
}

const records = readdirSync(RECORDS_DIR)
  .filter((file) => file.endsWith('.md') && !NOT_RECORDS.has(file))
  .sort()
  .map((file) =>
    parseRecord(file, readFileSync(join(RECORDS_DIR, file), 'utf8')),
  );

describe('native simulation admission records', () => {
  test('there are records to check', () => {
    expect(records.length).toBeGreaterThan(0);
  });

  test('the index lists every record', () => {
    const index = readFileSync(join(RECORDS_DIR, 'README.md'), 'utf8');
    for (const record of records) {
      expect(index).toContain(`(${record.file})`);
    }
  });

  for (const record of records) {
    describe(record.file, () => {
      const { fields } = record;

      test('uses known values', () => {
        expect(STATUSES.has(fields.status)).toBe(true);
        expect(LIMITS.has(fields.limit)).toBe(true);
        expect(WEBGPU_ATTEMPT.has(fields.webgpuAttempt)).toBe(true);
      });

      test('has every section, in order', () => {
        const positions = SECTIONS.map((heading) =>
          record.body.indexOf(`${heading}\n`),
        );
        for (const position of positions) expect(position).toBeGreaterThan(-1);
        expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      });

      test('cites its preset as it is now', () => {
        if (fields.preset === 'none') {
          expect(fields.presetHash).toBe('none');
          return;
        }
        // A changed preset makes the record stale: check the record still
        // holds, then update the hash.
        expect(presetHashNow(fields.preset)).toBe(fields.presetHash);
      });

      test('matches what its status claims', () => {
        const evidencePath =
          fields.evidence === 'none' ? null : join(REPO_ROOT, fields.evidence);
        switch (fields.status) {
          case 'needs-attempt':
            expect(fields.preset).toBe('none');
            expect(evidencePath).toBeNull();
            break;
          case 'needs-measurement':
            expect(fields.preset).not.toBe('none');
            expect(evidencePath).toBeNull();
            break;
          case 'admitted':
            expect(fields.preset).not.toBe('none');
            expect(fields.webgpuAttempt).toBe('yes');
            expect(['none', 'unknown']).not.toContain(fields.limit);
            expect(evidencePath).not.toBeNull();
            expect(existsSync(evidencePath as string)).toBe(true);
            break;
          case 'closed':
            expect(section(record, '## Decision').length).toBeGreaterThan(40);
            if (evidencePath) expect(existsSync(evidencePath)).toBe(true);
            break;
        }
      });
    });
  }

  test('nothing is admitted without a committed measurement', () => {
    const admitted = records.filter(
      (record) => record.fields.status === 'admitted',
    );
    for (const record of admitted) {
      expect(record.fields.evidence).not.toBe('none');
    }
  });
});
