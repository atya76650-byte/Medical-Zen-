import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('AccessibleDialog keeps focus stable across parent re-renders when onClose identity changes', () => {
  const dialogPath = path.resolve(process.cwd(), 'src/components/common/AccessibleDialog.tsx');
  const source = fs.readFileSync(dialogPath, 'utf8');

  assert.match(source, /useRef\(onClose\)/, 'onClose should be stored in a ref to keep focus effect stable');
  assert.match(source, /\}, \[open\]\);/, 'focus/keydown effect must only depend on [open], not [open, onClose]');
  assert.equal(/\}, \[open,\s*onClose\]\);/.test(source), false, 'must not re-run focus effect when onClose changes');
  assert.match(
    source,
    /!panelRef\.current\.contains\(/,
    'initial dialog focus fallback must not steal focus from an already-focused child input'
  );
});
