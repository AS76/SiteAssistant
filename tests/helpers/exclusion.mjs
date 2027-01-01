import { excludedModules } from '../../server/module-access.mjs';

// S5 excludes the `hse` capability at the effective-grant level: no preset,
// per-member decision, owner or demo role can activate it, and every endpoint
// of the area answers 403 MODULE_FORBIDDEN. The domain logic was not removed,
// so these suites exercise it by lifting the exclusion for the test process —
// exactly the operation a future re-activation would perform, which also keeps
// that path covered. The shipped exclusion is pinned by
// tests/hse-exclusion.test.mjs.
export function liftExcludedCapabilities() {
  excludedModules.delete('hse');
}
