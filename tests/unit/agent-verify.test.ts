/** `verify` must run the tests a code change can break, not only its guards. */
import { expect, test } from 'bun:test';
import { collect } from '../../scripts/agent-verify.ts';

test.each([
  'src/js/app.ts',
  'scripts/where.ts',
  'packages/milkdrop-toolchain/src/expression.ts',
  'functions/mcp.ts',
])('%s runs the quick gate and the affected tests', (file) => {
  const plan = collect([file]);
  expect(plan.guards).toContain('check:quick');
  expect(plan.tests).toEqual(['test:changed']);
});

test('a docs change runs its guards and no tests', () => {
  const plan = collect(['docs/TESTING.md']);
  expect(plan.guards).toEqual([
    'check:doc-references',
    'check:readme-claims',
    'check:guardrails-doc',
    'check:stale-paths',
  ]);
  expect(plan.tests).toEqual([]);
});

test('a learn page change also checks the generated SEO surface', () => {
  const plan = collect(['docs/learn/01-what-is-milkdrop.md']);
  expect(plan.guards).toContain('check:seo');
  expect(plan.tests).toEqual([]);
});

test('an authoring reference change checks the generated reference', () => {
  const plan = collect(['docs/authoring/reference.md']);
  expect(plan.guards).toContain('check:authoring-docs');
});
