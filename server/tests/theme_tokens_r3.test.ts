import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const SRC_ROOT = path.resolve(process.cwd(), 'src');
const TOKENS_FILE = path.join(SRC_ROOT, 'styles', 'tokens.css');
const COLOR_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g;

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (/\.(css|ts|tsx)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('Rule 15 (Task R3): zero hardcoded color literals outside src/styles/tokens.css', () => {
  const files = walkSourceFiles(SRC_ROOT);
  const violations: string[] = [];

  for (const file of files) {
    if (path.resolve(file) === path.resolve(TOKENS_FILE)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const matches = line.match(COLOR_LITERAL_RE);
      if (matches && matches.length > 0) {
        violations.push(`${path.relative(process.cwd(), file)}:${idx + 1}: ${matches.join(', ')}`);
      }
    });
  }

  assert.deepEqual(violations, [], `Found hardcoded color literals:\n${violations.join('\n')}`);
});

test('Rule 15 (Task R3): tokens.css defines light and dark theme palettes', () => {
  const tokensCss = fs.readFileSync(TOKENS_FILE, 'utf8');
  assert.match(tokensCss, /\[data-theme='light'\]/);
  assert.match(tokensCss, /\[data-theme='dark'\]/);
  assert.match(tokensCss, /color-scheme:\s*light/);
  assert.match(tokensCss, /color-scheme:\s*dark/);

  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  assert.match(indexHtml, /localStorage\.getItem\('sa_theme'\)/);
  assert.match(indexHtml, /data-theme/);
});
