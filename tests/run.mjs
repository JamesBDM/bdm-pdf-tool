// Run the Datum save-format tests.
//
//   npm test                 the standard run (a few minutes)
//   npm test -- --large 150  also save a 150MB set, to check the ceiling holds
//   npm test -- --only measure,agent   run just those suites (save, measure, agent, view, offline)
//
import path from 'node:path';
import { buildAppUnderTest, serve, report, WORK, HERE } from './harness.mjs';
import { ensureFixtures, ensureLarge, ensureTitleBlock } from './fixtures.mjs';
import { roundTrip, reopenAndCompatibility, photosAndProjectStream } from './save-format.test.mjs';
import { measurementMaths } from './measure.test.mjs';
import { agentApi } from './agent-api.test.mjs';
import { sharpView } from './view.test.mjs';
import { worksOffline } from './offline.test.mjs';

const args = process.argv.slice(2);
const only = args.includes('--only') ? String(args[args.indexOf('--only') + 1] || '').split(',') : null;
const want = name => !only || only.includes(name);
const largeAt = args.includes('--large') ? Number(args[args.indexOf('--large') + 1] || 150) : 0;
const fixtures = path.join(WORK, 'fixtures');

console.log('Building a copy of the app with the CDN libraries served locally…');
buildAppUnderTest();

console.log('Building test drawings…');
const made = await ensureFixtures(fixtures);
console.log(made.length ? '  created ' + made.join(', ') : '  reusing cached drawings');

const titleBlock = await ensureTitleBlock(fixtures);

const server = await serve();
let failed = 0;
try {
  if (want('save')) {
    failed += await roundTrip(server.port, path.join(fixtures, 'heavy.pdf'));
    failed += await reopenAndCompatibility(server.port, path.join(fixtures, 'plain-8p.pdf'));
    failed += await photosAndProjectStream(server.port, path.join(fixtures, 'plain-8p.pdf'));
  }
  if (want('measure')) failed += await measurementMaths(server.port, path.join(fixtures, 'plain-8p.pdf'));
  if (want('agent')) failed += await agentApi(server.port, path.join(fixtures, 'plain-8p.pdf'), titleBlock);

  if (want('view')) failed += await sharpView(server.port, path.join(fixtures, 'plain-8p.pdf'), fixtures);

  if (want('offline')) failed += await worksOffline(path.join(fixtures, 'plain-8p.pdf'));

  if (largeAt) {
    console.log('\nBuilding a ' + largeAt + 'MB set (this takes a minute)…');
    const big = await ensureLarge(fixtures, largeAt);
    failed += await roundTrip(server.port, big);
  }
} finally {
  await server.close();
}

console.log('\n' + (failed ? failed + ' CHECK(S) FAILED' : 'All checks passed.'));
process.exit(failed ? 1 : 0);
