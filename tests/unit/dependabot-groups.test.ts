import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Group = { patterns?: string[]; 'exclude-patterns'?: string[] };

const config = Bun.YAML.parse(
  readFileSync(join(import.meta.dir, '../../.github/dependabot.yml'), 'utf8'),
) as {
  updates: { 'package-ecosystem': string; groups: Record<string, Group> }[];
};
const groups =
  config.updates.find((update) => update['package-ecosystem'] === 'bun')
    ?.groups ?? {};
const { 'minor-and-patch': catchAll, ...named } = groups;
const namedPackages = Object.values(named).flatMap(
  ({ patterns }) => patterns ?? [],
);

describe('Dependabot groups', () => {
  test('minor-and-patch leaves every named group its packages', () => {
    expect(namedPackages).toContain('playwright');
    expect([...(catchAll?.['exclude-patterns'] ?? [])].sort()).toEqual(
      [...namedPackages].sort(),
    );
  });

  test('named groups spell packages out, since a wildcard loses to minor-and-patch', () => {
    expect(namedPackages.filter((name) => name.includes('*'))).toEqual([]);
  });
});
