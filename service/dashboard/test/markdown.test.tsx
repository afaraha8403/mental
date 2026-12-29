import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../src/markdown';

const html = (text: string) => render(<Markdown text={text} />).container.querySelector('.prose')!.innerHTML;

describe('Markdown', () => {
  it('shows what notes hold: headings, paragraphs, emphasis, code and rules', () => {
    expect(html('## Why\n\nOne **bold** and *soft*\nline with `a*b*c`.\n\n---\n\nsnake_case_name stays')).toBe(
      '<h3>Why</h3><p>One <strong>bold</strong> and <em>soft</em> line with <code>a*b*c</code>.</p><hr><p>snake_case_name stays</p>',
    );
  });

  it('nests lists, numbers them, and marks tasks', () => {
    expect(html('- a\n  goes on\n  - b\n    1. c\n- d')).toBe('<ul><li>a goes on<ul><li>b<ol><li>c</li></ol></li></ul></li><li>d</li></ul>');
    expect(html('3. x\n4. y')).toBe('<ol start="3"><li>x</li><li>y</li></ol>');
    expect(html('- [x] one\n- [ ] two')).toContain('Done: </span>one</li>');
  });

  it('shows a fenced block word for word, also when nothing closes it', () => {
    expect(html('```ts\nconst a = "**b**";\n\n# not a heading')).toContain('<code>const a = "**b**";\n\n# not a heading</code>');
  });

  it('makes a table, with empty cells for short rows', () => {
    const out = html('| A | B |\n| --- | :-: |\n| 1 \\| 2 | x |\n| y |\n\nafter');
    expect(out).toContain('<td>1 | 2</td><td>x</td>');
    expect(out).toContain('<td>y</td><td></td>');
    expect(out).toContain('<p>after</p>');
  });

  it('runs nothing from a note, and links only to the web', () => {
    const out = html('<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://example.com/x) ![p](https://example.com/p.png) https://example.com/y.');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).not.toContain('javascript:alert(1)"');
    expect(out).not.toContain('<img');
    expect([...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(['https://example.com/x', 'https://example.com/p.png', 'https://example.com/y']);
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it.each(['*', '[', '> ', '- ', '`', '|', ' ', '\n', '- a\n\n', '**a ', '_a_', '[a](', '- a\n  b\n', '|a|\n|-|\n', '# a\n', 'x'])('ends for 1 MiB of %j', (part) => {
    const start = performance.now();
    html(part.repeat(Math.ceil(2 ** 20 / part.length)));
    expect(performance.now() - start).toBeLessThan(4000);
  });
});
