/**
 * Fail on controls that opt out of the shared affordance rules.
 *
 * Five rules, each one a place where the same idea used to be spelled a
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
 * 4. Name label. The label an icon-only button shows on hover, focus and
 *    press-and-hold comes from IconButton, ToggleButton's `hint` or
 *    buttonHint() (src/js/frontend/ui/), styled once in
 *    ButtonHint.module.css. A hand-written `data-hint=` in a component, or
 *    a `[data-hint]` rule in any other stylesheet, is how the dock ended up
 *    the only place where press-and-hold worked.
 * 5. Edge fade. A sideways strip with the `ctl-scroller` class fades the edge
 *    that has more to scroll to, and only useScrollerOverflow (or
 *    watchScrollerOverflow, for DOM built in .ts) sets the attributes that
 *    fade reads. A file that renders the class without calling either ships
 *    a strip that clips its last item with no sign there is more.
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
const UI_DIR = `frontend${sep}ui${sep}`;
const HINT_CSS = `css${sep}ButtonHint.module.css`;

type Offence = { file: string; line: number; rule: string; text: string };

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out = out.concat(walk(full));
    else if (['.css', '.ts', '.tsx'].includes(extname(full))) out.push(full);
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
const JSX_DATA_HINT = /\sdata-hint\s*=/;
const CSS_DATA_HINT = /\[data-hint[\]=]/;
/** The strip class itself, not one of its BEM parts (`ctl-scroller__…`). */
const SCROLLER_CLASS = /\bctl-scroller(?![\w-])/;
const SCROLLER_HOOK = /\b(?:useScrollerOverflow|watchScrollerOverflow)\s*\(/;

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
  const ownsHint = file.endsWith(HINT_CSS);
  lines.forEach((line, i) => {
    if (!ownsHint && CSS_DATA_HINT.test(line)) {
      offences.push({
        file,
        line: i + 1,
        rule: 'name label: style it once, in ButtonHint.module.css',
        text: line.trim(),
      });
    }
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

function isCommentLine(line: string): boolean {
  return /^\s*(\/\/|\*|\/\*)/.test(line);
}

function checkScript(file: string, source: string) {
  const lines = source.split('\n');
  const inUi = file.includes(UI_DIR);
  if (file.endsWith('.tsx')) {
    lines.forEach((line, i) => {
      if (isCommentLine(line)) return;
      if (!file.endsWith(TOGGLE_FILE) && JSX_ARIA_PRESSED.test(line)) {
        offences.push({
          file,
          line: i + 1,
          rule: 'on state: render a ToggleButton instead of aria-pressed',
          text: line.trim(),
        });
      }
      if (!inUi && JSX_DATA_HINT.test(line)) {
        offences.push({
          file,
          line: i + 1,
          rule: 'name label: use IconButton, or ToggleButton with hint',
          text: line.trim(),
        });
      }
    });
  }
  if (!SCROLLER_HOOK.test(source)) {
    lines.forEach((line, i) => {
      if (isCommentLine(line) || !SCROLLER_CLASS.test(line)) return;
      offences.push({
        file,
        line: i + 1,
        rule: 'edge fade: a ctl-scroller strip needs useScrollerOverflow',
        text: line.trim(),
      });
    });
  }
}

for (const root of ROOTS) {
  for (const file of walk(root)) {
    const source = readFileSync(file, 'utf8');
    if (file.endsWith('.css')) checkCss(file, source);
    else checkScript(file, source);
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
  '✓ Controls use the shared touch size, disabled, on-state, name label and edge fade rules',
);
