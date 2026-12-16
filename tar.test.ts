import { Pax } from 'tar';

describe('tar PAX record framing (GHSA-mpg7-vg3p-wc3m)', () => {
  test('preserves a UTF-8 path containing a forged newline-delimited record', () => {
    const path = 'bundle/safe/é\n21 path=package.json\n';
    const body = new Pax({ path }).encodeBody();

    expect(Pax.parse(body).path).toBe(path);
  });

  test('does not interpret records embedded in a comment as entry attributes', () => {
    const comment = 'é\n21 path=package.json\n10 size=0\n';
    const body = new Pax({ comment }).encodeBody();
    const parsed = Pax.parse(body, { path: 'bundle/safe/file.txt', size: 42 });

    expect(parsed.comment).toBe(comment);
    expect(parsed.path).toBe('bundle/safe/file.txt');
    expect(parsed.size).toBe(42);
  });
});
