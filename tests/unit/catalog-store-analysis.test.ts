import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  createCatalogAnalysis,
  deriveFidelityTier,
  getValidatedCatalogOverrides,
} from '../../src/js/milkdrop/catalog-store-analysis.ts';
import { toCatalogEntry } from '../../src/js/milkdrop/catalog-store-projection.ts';

test('measured visual results override inferred fidelity and evidence tier', () => {
  const compiled = compileMilkdropPresetSource(
    'title=Measured Visual Preset\nvideo_echo=1\nwavecode_0_enabled=1\n',
    {
      id: 'measured-visual',
      title: 'Measured Visual Preset',
      origin: 'bundled',
    },
  );

  const overrides = getValidatedCatalogOverrides(
    {
      id: 'measured-visual',
      title: 'Measured Visual Preset',
      file: '/milkdrop-presets/measured-visual.milk',
    },
    compiled,
    [
      {
        id: 'measured-visual',
        fidelityClass: 'near-exact',
        visualEvidenceTier: 'visual',
        suiteStatus: 'pass',
        certificationStatus: 'certified',
        certificationReason: null,
        requiredBackend: 'webgpu',
        actualBackend: 'webgpu',
      },
    ],
  );

  expect(overrides).toEqual(
    expect.objectContaining({
      expectedFidelityClass: 'near-exact',
      visualEvidenceTier: 'visual',
      evidence: {
        ...compiled.ir.compatibility.parity.evidence,
        runtime: 'smoke-tested',
        visual: 'reference-suite',
      },
      visualCertification: {
        status: 'certified',
        measured: true,
        source: 'reference-suite',
        fidelityClass: 'near-exact',
        visualEvidenceTier: 'visual',
        requiredBackend: 'webgpu',
        actualBackend: 'webgpu',
        reasons: [],
        mismatchRatio: null,
        failThreshold: null,
      },
    }),
  );
});

test('bundled catalog entries downgrade optimistic labels without measured evidence', () => {
  const source = {
    id: 'bundled-exact',
    title: 'Bundled Exact',
    raw: 'title=Bundled Exact\n',
    origin: 'bundled' as const,
  };
  const compiled = compileMilkdropPresetSource(source.raw, source);

  const entry = toCatalogEntry(source, compiled, null, {
    expectedFidelityClass: 'exact',
    visualEvidenceTier: 'visual',
    certification: 'bundled',
    corpusTier: 'bundled',
  });

  expect(entry).toEqual(
    expect.objectContaining({
      fidelityClass: 'partial',
      visualEvidenceTier: 'runtime',
      visualCertification: expect.objectContaining({
        status: 'uncertified',
        measured: false,
        source: 'inferred',
        fidelityClass: 'partial',
        visualEvidenceTier: 'runtime',
        requiredBackend: 'webgpu',
        actualBackend: null,
      }),
      evidence: expect.objectContaining({
        visual: 'not-captured',
      }),
    }),
  );
});

test('deriveFidelityTier does not promote reference-only presets without a measured result', () => {
  expect(deriveFidelityTier('100-square')).toBe('unmeasured');
});

test('deriveFidelityTier returns measured-checksum for a parity-corpus preset with baseline checksums', () => {
  expect(deriveFidelityTier('parity-feedback-01')).toBe('measured-checksum');
  expect(deriveFidelityTier('parity-hybrid-08')).toBe('measured-checksum');
});

test('deriveFidelityTier returns unmeasured for a preset without any evidence', () => {
  expect(deriveFidelityTier('unknown-local-fixture')).toBe('unmeasured');
  expect(deriveFidelityTier('random-ad-hoc-preset')).toBe('unmeasured');
});

test('deriveFidelityTier returns semantic-only when the compiler can parse but no evidence exists', () => {
  expect(
    deriveFidelityTier('some-compilable-preset', { isCompiled: true }),
  ).toBe('semantic-only');
});

test('the compiled-preset cache keeps only the most recently used presets', () => {
  const compiles: string[] = [];
  const analysis = createCatalogAnalysis({
    maxCacheSize: 2,
    compilePresetImpl: (raw, source) => {
      compiles.push(source?.id ?? '');
      return compileMilkdropPresetSource(raw, source);
    },
  });
  const source = (id: string) => ({
    id,
    title: id,
    raw: `title=${id}\n`,
    origin: 'bundled' as const,
  });

  const first = analysis.getCompiled(source('a'));
  analysis.getCompiled(source('b'));
  // A hit refreshes recency, so 'b' is now the oldest.
  expect(analysis.getCompiled(source('a'))).toBe(first);
  analysis.getCompiled(source('c'));

  expect(analysis.getCachedCompiled('a')).toBe(first);
  expect(analysis.getCachedCompiled('b')).toBeNull();
  expect(analysis.getCachedCompiled('c')).not.toBeNull();
  expect(compiles).toEqual(['a', 'b', 'c']);

  // An evicted preset just compiles again when it comes back.
  analysis.getCompiled(source('b'));
  expect(compiles).toEqual(['a', 'b', 'c', 'b']);
  expect(analysis.getCachedCompiled('a')).toBeNull();
});
