// @ts-check
// The body of scripts/check.d/86-stryker-mutate, which says what it checks.
// Run from the top of the checkout it checks, with `--concurrency` on the
// command line: each stryker.config.mjs sizes its runner count on import
// (scripts/stryker-concurrency.mjs), which throws when memory is short, and
// skips that when `--concurrency` is passed. This check starts no runner.
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const fromHere = createRequire(import.meta.url);
const core = fromHere.resolve('@stryker-mutator/core/package.json');
/** @type {{ Minimatch: new (pattern: string) => { hasMagic(): boolean, set: unknown[] } }} */
const { Minimatch } = createRequire(core)('minimatch');
// Not in the package exports, so loaded by path: a Stryker upgrade that moves
// it fails here, loudly.
/** @type {{ MUTATION_RANGE_REGEX: RegExp }} */
const { MUTATION_RANGE_REGEX } = await import(
  pathToFileURL(join(dirname(core), 'dist/src/fs/mutate-pattern-constants.js'))
    .href
);

/** @type {{ workspaces?: string[] }} */
const { workspaces = [] } = JSON.parse(readFileSync('package.json', 'utf8'));
const log = console.log;
let failed = false;
/** @param {string} message */
const fail = (message) => {
  console.error(message);
  failed = true;
};
for (const workspace of workspaces
  .flatMap((pattern) => globSync(pattern))
  .sort()) {
  const file = `${workspace}/stryker.config.mjs`;
  if (!existsSync(file)) continue;
  // Each config logs its runner count on import; this check has no use for it.
  console.log = () => {};
  /** @type {{ default: { mutate?: unknown } }} */
  const { default: config } = await import(pathToFileURL(resolve(file)).href);
  console.log = log;
  const mutate = config.mutate ?? [];
  if (!Array.isArray(mutate)) {
    fail(`${file}: mutate is not a list`);
    continue;
  }
  for (const entry of mutate) {
    if (entry.startsWith('!')) continue;
    const path = MUTATION_RANGE_REGEX.exec(entry)?.[1] ?? entry;
    // A brace (`src/{a,b}.ts`) expands to several patterns without magic: a glob too.
    const pattern = new Minimatch(path);
    if (pattern.hasMagic() || pattern.set.length > 1) continue;
    const target = resolve(workspace, path);
    if (!existsSync(target)) {
      fail(`${file}: mutate names ${entry}, which does not exist`);
    } else if (!statSync(target).isFile()) {
      fail(
        `${file}: mutate names ${entry}, a directory, which Stryker mutates nothing for`,
      );
    }
  }
}
process.exit(failed ? 1 : 0);
