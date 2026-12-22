/**
 * Behavioural coverage for the shared control rules guard
 * (scripts/check-affordances.ts).
 *
 * Each case runs the real script against fixture files, so the test cannot
 * drift from the guard the gate runs. The fixtures are the spellings the
 * guard replaced: a hand-written 44px target, a disabled control dimmed to
 * its own opacity, a component writing aria-pressed itself, a name label
 * spelled by hand, and a sideways strip with no edge fade.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function runGuard(files: Record<string, string>): {
  code: number;
  output: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'affordances-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const path = join(dir, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    const result = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/check-affordances.ts', dir],
      cwd: process.cwd(),
    });
    return {
      code: result.exitCode ?? 1,
      output:
        new TextDecoder().decode(result.stdout) +
        new TextDecoder().decode(result.stderr),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('check:affordances', () => {
  test('rejects a touch target written as a literal 44px', () => {
    const { code, output } = runGuard({
      'a.css':
        '@media (pointer: coarse) {\n  .tab {\n    min-height: 44px;\n  }\n}\n',
    });
    expect(code).toBe(1);
    expect(output).toContain('a.css:3');
    expect(output).toContain('--touch-target-min');
  });

  test('accepts the token, and 44px in a property that is not a size', () => {
    const { code } = runGuard({
      'a.css':
        '.tab {\n  min-height: var(--touch-target-min);\n  inset: 0 44px;\n}\n',
    });
    expect(code).toBe(0);
  });

  test('rejects a disabled control dimmed to its own opacity', () => {
    const { code, output } = runGuard({
      'a.css':
        '.btn {\n  color: red;\n}\n\n.btn:disabled {\n  opacity: 0.4;\n}\n',
    });
    expect(code).toBe(1);
    expect(output).toContain('a.css:6');
    expect(output).toContain('--disabled-opacity');
  });

  test('covers aria-disabled, and leaves opacity outside disabled rules alone', () => {
    expect(
      runGuard({
        'a.css': '.item[aria-disabled="true"] {\n  opacity: 0.55;\n}\n',
      }).code,
    ).toBe(1);
    expect(runGuard({ 'a.css': '.hint {\n  opacity: 0.6;\n}\n' }).code).toBe(0);
  });

  test('accepts a disabled rule that resets to full opacity', () => {
    const { code } = runGuard({
      'a.css': '.btn:disabled {\n  color: grey;\n  opacity: 1;\n}\n',
    });
    expect(code).toBe(0);
  });

  test('rejects aria-pressed written by hand in a component', () => {
    const { code, output } = runGuard({
      'Star.tsx':
        'export const Star = ({ on }: { on: boolean }) => (\n  <button type="button" aria-pressed={on} />\n);\n',
    });
    expect(code).toBe(1);
    expect(output).toContain('Star.tsx:2');
    expect(output).toContain('ToggleButton');
  });

  test('allows aria-pressed inside ToggleButton itself', () => {
    const { code } = runGuard({
      'ui/ToggleButton.tsx':
        'export const ToggleButton = ({ pressed }: { pressed: boolean }) => (\n  <button type="button" aria-pressed={pressed} />\n);\n',
    });
    expect(code).toBe(0);
  });

  test('rejects a name label spelled by hand, in a component or a stylesheet', () => {
    const { code, output } = runGuard({
      'Dock.tsx':
        'export const Dock = () => (\n  <button type="button" aria-label="Share" data-hint="Share" />\n);\n',
      'dock.css': '.btn[data-hint]::after {\n  content: attr(data-hint);\n}\n',
    });
    expect(code).toBe(1);
    expect(output).toContain('Dock.tsx:2');
    expect(output).toContain('IconButton');
    expect(output).toContain('dock.css:1');
  });

  test('allows the name label inside the shared ui folder and its stylesheet', () => {
    const { code } = runGuard({
      'js/frontend/ui/IconButton.tsx':
        'export const IconButton = ({ label }: { label: string }) => (\n  <button type="button" aria-label={label} data-hint={label} />\n);\n',
      'css/ButtonHint.module.css':
        '.hint[data-hint]::after {\n  content: attr(data-hint);\n}\n',
    });
    expect(code).toBe(0);
  });

  test('rejects a sideways strip that never sets up its edge fade', () => {
    const { code, output } = runGuard({
      'Rail.tsx':
        'export const Rail = () => (\n  <div className="ctl-scroller">\n    <span className="ctl-scroller__item" />\n  </div>\n);\n',
    });
    expect(code).toBe(1);
    expect(output).toContain('Rail.tsx:2');
    expect(output).toContain('useScrollerOverflow');
    expect(output).not.toContain('Rail.tsx:3');
  });

  test('accepts a strip whose component calls useScrollerOverflow', () => {
    const { code } = runGuard({
      'Rail.tsx':
        'export const Rail = () => {\n  const ref = useScrollerOverflow();\n  return <div ref={ref} className="ctl-scroller" />;\n};\n',
    });
    expect(code).toBe(0);
  });

  test('the repository itself passes', () => {
    const result = Bun.spawnSync({
      cmd: ['bun', 'run', 'scripts/check-affordances.ts'],
      cwd: process.cwd(),
    });
    expect(result.exitCode).toBe(0);
  });
});
