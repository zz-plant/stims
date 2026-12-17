/**
 * Fail on controls that opt out of the shared affordance rules.
 *
 * Three rules, each one a place where the same idea used to be spelled a
 * different way in every file, so the spellings drifted:
 *
 * 1. Touch size. A size declaration of 44px (or 2.75rem) is the fingertip
 *    minimum written out by hand. Use var(--touch-target-min) from
 *    tokens.css, so there is one number to change and grep finds every
 *    target. Literal 44px values in other properties (an inset, a shadow)
 *    are not touch sizes and pass.
 * 2. Disabled. An `opacity` inside a rule for `:disabled`, `[disabled]` or
 *    `[aria-disabled="true"]` must be var(--disabled-opacity). Disabled
 *    controls ranged from 0.4 to 0.6, so "unavailable" and "a little quieter"
 *    looked alike. A rule that resets to `opacity: 1` and draws the state
 *    with colour instead passes.
 * 3. On state. In a React component, `aria-pressed` comes from ToggleButton
 *    (src/js/frontend/ui/ToggleButton.tsx), which makes it the one styling
 *    hook for "on". A hand-written `aria-pressed=` is the start of a fifth
 *    spelling. The editor pane builds its DOM imperatively in .ts files and
 *    sets aria-pressed with setAttribute; that is outside this rule.
 *
 * Roots default to src; a caller may pass roots as arguments, which is how
 * the test suite runs this against fixtures.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, sep } from 'node:path';

const ARG_ROOTS = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const ROOTS = ARG_ROOTS.length > 0 ? ARG_ROOTS : ['src'];

const TOKENS_FILE = `css${sep}tokens.css`;
const TOGGLE_FILE = `ui${sep}ToggleButton.tsx`;

type Offence = { file: string; line: number; rule: string; text: string };

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out = out.concat(walk(full));
    else if (['.css', '.tsx'].includes(extname(full))) out.push(full);
  }
  return out;
}

const TOUCH_SIZE =
  /^\s*(?:min-|max-)?(?:height|width|block-size|inline-size)\s*:\s*(?:44px|2\.75rem)\s*(?:!important\s*)?;/;
const DISABLED_SELECTOR =
  /:disabled|\[disabled\]|\[aria-disabled=["']?true["']?\]/;
/**
 * A dimmed literal. `opacity: 1` passes: a few light-theme rules draw the
 * disabled state with colours at full opacity instead, for contrast.
 */
const LITERAL_OPACITY = /\bopacity\s*:\s*0?\.\d+\s*(?:!important\s*)?;/;
const JSX_ARIA_PRESSED = /\saria-pressed\s*=/;

/** Strips comments but keeps every newline, so line numbers still match. */
function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

const offences: Offence[] = [];

function checkCss(file: string, raw: string) {
  if (file.endsWith(TOKENS_FILE)) return;
  const source = stripCssComments(raw);
  const lines = source.split('\n');
  lines.forEach((line, i) => {
    if (TOUCH_SIZE.test(line)) {
      offences.push({
        file,
        line: i + 1,
        rule: 'touch size: use var(--touch-target-min)',
        text: line.trim(),
      });
    }
  });
  // Innermost rule blocks: a selector, then a body with no nested braces.
  const block = /([^{}]*)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null = block.exec(source);
  while (match !== null) {
    const selector = match[1].split(';').at(-1) ?? '';
    if (DISABLED_SELECTOR.test(selector)) {
      const body = match[2];
      const opacity = LITERAL_OPACITY.exec(body);
      if (opacity) {
        const at = match.index + match[1].length + 1 + opacity.index;
        offences.push({
          file,
          line: lineOf(source, at),
          rule: 'disabled: use var(--disabled-opacity)',
          text: opacity[0].trim(),
        });
      }
    }
    match = block.exec(source);
  }
}

function checkTsx(file: string, source: string) {
  if (file.endsWith(TOGGLE_FILE)) return;
  source.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    if (JSX_ARIA_PRESSED.test(line)) {
      offences.push({
        file,
        line: i + 1,
        rule: 'on state: render a ToggleButton instead of aria-pressed',
        text: line.trim(),
      });
    }
  });
}

for (const root of ROOTS) {
  for (const file of walk(root)) {
    const source = readFileSync(file, 'utf8');
    if (file.endsWith('.css')) checkCss(file, source);
    else checkTsx(file, source);
  }
}

if (offences.length > 0) {
  console.error(
    `check:affordances found ${offences.length} control(s) outside the shared rules:\n`,
  );
  for (const o of offences) {
    console.error(`  ${o.file}:${o.line}  ${o.rule}\n    ${o.text}`);
  }
  console.error(
    '\nThe rules and their reasons are in scripts/check-affordances.ts and DESIGN.md.',
  );
  process.exit(1);
}
console.log(
  '✓ Controls use the shared touch size, disabled and on-state rules',
);
