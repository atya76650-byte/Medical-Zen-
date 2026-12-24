import test from 'node:test';
import assert from 'node:assert/strict';
import { isDemoModeAllowed, isDemoQueryParamPresent, isDemoModeActive } from './demoMode.ts';

test('isDemoModeAllowed is permanently false in every environment even with flags enabled', () => {
  assert.equal(isDemoModeAllowed({ DEV: false, PROD: true, VITE_ENABLE_DEMO_MODE: 'true' }), false);
  assert.equal(isDemoModeAllowed({ DEV: true, PROD: true, VITE_ENABLE_DEMO_MODE: 'true' }), false);
  assert.equal(isDemoModeAllowed({ DEV: true, PROD: false, VITE_ENABLE_DEMO_MODE: 'false' }), false);
  assert.equal(isDemoModeAllowed({ DEV: true, PROD: false }), false);
  assert.equal(isDemoModeAllowed({ DEV: true, PROD: false, VITE_ENABLE_DEMO_MODE: 'true' }), false);
});

test('isDemoQueryParamPresent always returns false', () => {
  assert.equal(isDemoQueryParamPresent('?demo=1'), false);
  assert.equal(isDemoQueryParamPresent('?foo=bar&demo=true'), false);
  assert.equal(isDemoQueryParamPresent('?demo=0'), false);
  assert.equal(isDemoQueryParamPresent(''), false);
});

test('isDemoModeActive cannot activate even when ?demo=1, DEV=true, and storageFlag=1 are set', () => {
  assert.equal(
    isDemoModeActive({ DEV: false, PROD: true, VITE_ENABLE_DEMO_MODE: 'true' }, '?demo=1', '1'),
    false
  );
  assert.equal(
    isDemoModeActive({ DEV: true, PROD: false, VITE_ENABLE_DEMO_MODE: 'true' }, '?demo=1', null),
    false
  );
  assert.equal(
    isDemoModeActive({ DEV: true, PROD: false, VITE_ENABLE_DEMO_MODE: 'true' }, '', '1'),
    false
  );
  assert.equal(
    isDemoModeActive({ DEV: true, PROD: false, VITE_ENABLE_DEMO_MODE: 'true' }, '', null),
    false
  );
});
