/**
 * The shell's stylesheet as one string: src/css/app-shell.css with its imports
 * replaced by the files they name, in order, as the build does.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS_DIR = join(import.meta.dir, '..', 'src', 'css');

export function readAppShellCss(): string {
  return readFileSync(join(CSS_DIR, 'app-shell.css'), 'utf8').replace(
    /^@import "([^"]+)";$/gmu,
    (_match, file: string) => readFileSync(join(CSS_DIR, file), 'utf8'),
  );
}
