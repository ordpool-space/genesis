/**
 * @test-kind unit
 * Real:   scripts/write-regtest-stack.mjs, src/proxy.conf.regtest.mjs, e2e/regtest/inscribe-fixtures.sh and
 *         build-cubes-index.sh as processes; the generated stack file this test run was started with
 * Faked:  nothing; the processes run without `E2E_SLOT` and stop before they reach a stack
 * Proves: nothing on regtest falls back to slot 0, whose stack can belong to somebody else's run: without a slot the
 *         generated file names no port, and the regtest start, its proxy and both chain scripts stop and say why
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { regtestStack } from './environments/regtest-stack.generated';

const APP = resolve('.');

/** The process without any variable of a slot, whatever this test run was started with. */
function withoutSlot(command: string, ...args: string[]): { code: number | null; said: string } {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(E2E_|REGTEST_)/.test(name)));
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: APP, env, encoding: 'utf8' });
  return { code: status, said: stdout + stderr };
}

describe('regtest needs a slot', () => {
  it('the generated file names ports exactly when it names a slot', () => {
    const { slot, electrs, ord, ordStock, ordpoolBackend } = regtestStack as Record<string, unknown>;
    const isPort = (port: unknown) => typeof port === 'number';
    expect([electrs, ord, ordStock, ordpoolBackend].map(isPort)).toEqual(Array(4).fill(slot !== null));
  });

  it('the regtest start stops', () => {
    const { code, said } = withoutSlot('node', 'scripts/write-regtest-stack.mjs', '--require-slot');
    expect([code, said]).toEqual([1, expect.stringContaining('E2E_SLOT is not set, so there is no regtest stack to talk to.')]);
  });

  it.each(['inscribe-fixtures.sh', 'build-cubes-index.sh'])('%s stops', (script) => {
    const { code, said } = withoutSlot('bash', `e2e/regtest/${script}`);
    expect(code).not.toBe(0);
    expect(said).toContain('E2E_SLOT: set E2E_SLOT to the slot your stack holds');
  });

  it('the proxy refuses a build without a slot and takes one with a slot', () => {
    const { code, said } = withoutSlot('node', '-e', 'import("./src/proxy.conf.regtest.mjs").then(() => console.log("taken"))');
    expect([code === 0, said.trim() === 'taken']).toEqual(Array(2).fill(regtestStack.slot !== null));
  });
});
