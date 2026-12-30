import { describe, expect, test } from 'bun:test';
import {
  renderInlineMarkdown,
  resolveMarkdownLinks,
} from '../../scripts/generate-whats-new.ts';

describe('renderInlineMarkdown', () => {
  test('renders code spans and bold', () => {
    expect(renderInlineMarkdown('The **Links** tab and `?breathe=6`')).toBe(
      'The <strong>Links</strong> tab and <code>?breathe=6</code>',
    );
  });

  test('leaves markup inside code spans literal', () => {
    expect(renderInlineMarkdown('`a **b** <c>`')).toBe(
      '<code>a **b** &lt;c&gt;</code>',
    );
  });

  test('escapes HTML outside code', () => {
    expect(renderInlineMarkdown('<script>x</script> & "q"')).toBe(
      '&lt;script&gt;x&lt;/script&gt; &amp; &quot;q&quot;',
    );
  });

  test('links repo-relative paths to GitHub, with a code-span label', () => {
    expect(
      renderInlineMarkdown('see [`docs/A.md`](./docs/A.md#part) for more'),
    ).toBe(
      'see <a href="https://github.com/zz-plant/stims/blob/main/docs/A.md#part"><code>docs/A.md</code></a> for more',
    );
  });

  test('keeps links with other schemes as plain text', () => {
    expect(renderInlineMarkdown('[x](javascript:alert(1))')).toBe(
      '[x](javascript:alert(1))',
    );
  });
});

describe('resolveMarkdownLinks', () => {
  test('points repo-relative links at GitHub and leaves the rest alone', () => {
    expect(
      resolveMarkdownLinks(
        '[lineage](./docs/A.md), [site](https://toil.fyi/) and `[x](./y.md)`',
      ),
    ).toBe(
      '[lineage](https://github.com/zz-plant/stims/blob/main/docs/A.md), [site](https://toil.fyi/) and `[x](./y.md)`',
    );
  });

  test('keeps a link whose text is a code span', () => {
    expect(resolveMarkdownLinks('[`docs/A.md`](./docs/A.md)')).toBe(
      '[`docs/A.md`](https://github.com/zz-plant/stims/blob/main/docs/A.md)',
    );
  });
});
