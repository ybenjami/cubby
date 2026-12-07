#!/usr/bin/env tsx
// Phase 2 demo: print a flatten plan for a folder. Pass --execute to actually
// perform the moves and then remove empties. Scope checks apply.
//
//   tsx server/scripts/flatten-demo.ts <folder> [--execute]
//
// This is a developer tool, not an end-user interface. Phase 4+ wires the
// same plan behind /api/propose.

import { prepareRoot } from '../src/fs/scope.js';
import { executeFlatten, planFlatten } from '../src/fs/flatten.js';
import { removeEmptyDirectories } from '../src/fs/empty.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const execute = args.includes('--execute');
  const folder = args.find((a) => !a.startsWith('--'));
  if (!folder) {
    console.error('usage: tsx server/scripts/flatten-demo.ts <folder> [--execute]');
    process.exit(2);
  }
  const root = await prepareRoot(folder);
  const plan = await planFlatten(root);
  console.log(
    JSON.stringify({
      plan: { count: plan.moves.length, collisionsResolved: plan.collisionsResolved },
    }),
  );
  for (const move of plan.moves) console.log(`  move ${move.from} -> ${move.to}`);
  for (const skipped of plan.skipped) console.log(`  skip ${skipped.path} (${skipped.reason})`);

  if (!execute) {
    console.log('dry run. pass --execute to apply.');
    return;
  }

  await executeFlatten(root, plan, (move) => console.log(`  moved ${move.from} -> ${move.to}`));
  const emptyResult = await removeEmptyDirectories(root, (p) => console.log(`  removed ${p}`));
  console.log(
    JSON.stringify({
      executed: { moves: plan.moves.length, emptyRemoved: emptyResult.removed.length },
    }),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('error:', message);
  process.exit(1);
});
