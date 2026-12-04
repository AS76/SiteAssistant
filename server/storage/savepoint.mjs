// Savepoint names are identifiers, never parameters: reject anything that is
// not a plain lowercase identifier so the caller cannot inject SQL.
const SAVEPOINT_NAME = /^[a-z_][a-z0-9_]*$/;

export function assertSavepointName(name) {
  if (typeof name !== 'string' || !SAVEPOINT_NAME.test(name)) {
    throw new Error('Invalid savepoint name.');
  }
  return name;
}

// Runs fn between SAVEPOINT and RELEASE. A rejected fn rolls back only its own
// work, so the surrounding transaction stays usable, and the original failure
// is rethrown even when the rollback itself fails.
export async function withSavepoint(exec, name, fn) {
  assertSavepointName(name);
  await exec(`SAVEPOINT ${name}`);
  try {
    const result = await fn();
    await exec(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (error) {
    try {
      await exec(`ROLLBACK TO SAVEPOINT ${name}`);
      await exec(`RELEASE SAVEPOINT ${name}`);
    } catch {
      // Keep the original failure visible: a failing rollback must not mask it.
    }
    throw error;
  }
}
