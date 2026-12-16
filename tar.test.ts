import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create, extract, Pax } from "tar";

const testWithNewlineFilename = process.platform === "win32" ? test.skip : test;

testWithNewlineFilename("PAX newlines cannot forge a path that overwrites package.json", async () => {
  const root = mkdtempSync(join(tmpdir(), "tar-pax-test-"));
  const source = join(root, "source");
  const output = join(root, "output");
  const filename = "é\n21 path=package.json\n";

  try {
    mkdirSync(join(source, "safe"), { recursive: true });
    mkdirSync(output);
    writeFileSync(join(output, "package.json"), "original");
    writeFileSync(join(source, "safe", filename), "archive content");

    await create({ file: join(root, "archive.tar"), cwd: source, prefix: "bundle" }, ["safe"]);
    await extract({ file: join(root, "archive.tar"), cwd: output });

    expect(readFileSync(join(output, "package.json"), "utf8")).toBe("original");
    expect(readFileSync(join(output, "bundle", "safe", filename), "utf8")).toBe("archive content");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
