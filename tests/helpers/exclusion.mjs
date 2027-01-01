import test from 'node:test';
import { excludedModules } from '../../server/module-access.mjs';

// S5 excludes the `hse` capability at the effective-grant level: no preset,
// per-member decision, owner or demo role can activate it, and every endpoint
// of the area answers 403 MODULE_FORBIDDEN. The domain logic was not removed,
// so the suites that exercise it lift the exclusion for the duration of each
// of their tests — exactly the operation a future re-activation would perform,
// which also keeps that path covered. The shipped exclusion is pinned by
// tests/hse-exclusion.test.mjs.
//
// The lift is scoped to each test and restored afterwards, so suites sharing
// a process (the tests/index.js aggregate or a combined run) never leak the
// lifted state into exclusion-sensitive suites.
export function liftedTest(name, options, fn) {
  let run = fn;
  let opts = options;
  if (typeof options === 'function') {
    run = options;
    opts = undefined;
  }
  if (typeof run !== 'function') return test(name, opts);
  return test(name, opts ?? {}, async t => {
    const lifted = excludedModules.has('hse');
    excludedModules.delete('hse');
    try {
      await run(t);
    } finally {
      if (lifted) excludedModules.add('hse');
    }
  });
}

export default liftedTest;
