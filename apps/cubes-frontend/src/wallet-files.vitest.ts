/**
 * @test-kind unit
 * Real:   the regtest workflow, the SDK's playwright-bootstrap.sh as a process, the folders the specs load a wallet from
 * Faked:  the wallet: a folder with a manifest, and a file of our own in place of a .crx
 * Proves: every lane that drives a wallet gets it through the SDK's script on every run, in the folder its specs load, and only the
 *         .crx is cached; the script fills the folder WALLET_EXTENSION_DIR names, and takes no .crx but the pinned one
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = 'node_modules/ordpool-sdk/e2e/playwright/playwright-bootstrap.sh';
const workflow = readFileSync(resolve('../../.github/workflows/e2e-cubes-regtest.yml'), 'utf8');
const [head, body] = workflow.split('\n    steps:\n') as [string, string];
const steps = body.split(/^ {6}- /m).slice(1).map((step) => step.replace(/\n(\n| {6}#)[\s\S]*$/, '').trimEnd());
const env = (name: string) => head.match(new RegExp(`^ {6}${name}: (.*)$`, 'm'))![1]!;
const withCrx = JSON.parse(env('WALLETS_WITH_CRX').slice(1, -1)) as string[];

describe('the wallet of a regtest lane', () => {
  const lanes = [...head.split('\n        wallet:\n')[1]!.matchAll(/^ {10}- ([\w-]+)$/gm)].map((m) => m[1]!);
  const borrowed = [...env('WALLET_EXTENSION').matchAll(/matrix\.wallet == '([\w-]+)' && '(\w+)'/g)].map((m) => [m[1]!, m[2]!] as const);
  const extensionOf = new Map(lanes.map((lane) => [lane, new Map(borrowed).get(lane) ?? lane]));

  it('is the one its specs load', () => {
    const specs = resolve('e2e/regtest/specs');
    const loads = readdirSync(specs).map((file) => ({ file, wallet: readFileSync(join(specs, file), 'utf8').match(/'\.\.\/extensions\/(\w+)'/)?.[1] }))
      .filter(({ wallet }) => wallet !== undefined);
    const staged = lanes.map((lane) => extensionOf.get(lane)!).filter((wallet) => [...withCrx, 'cat21wallet'].includes(wallet));
    expect(staged.sort()).toEqual(loads.map(({ wallet }) => wallet!).sort());
    expect(borrowed).toEqual([['ordinals-coins', 'xverse'], ['funding-notice', 'leather']]);
  });

  it('is unpacked into the folder the specs load it from, and its .crx is kept beside it', () => {
    const name = env('WALLET_EXTENSION');
    expect(env('WALLET_EXTENSION_DIR')).toBe(`\${{ github.workspace }}/apps/cubes-frontend/e2e/regtest/extensions/${name}`);
    expect(env('WALLET_CRX_DIR')).toBe(`\${{ github.workspace }}/apps/cubes-frontend/e2e/regtest/extensions/.crx/${name}`);
  });

  it('goes through the script on every run, and only the .crx is cached', () => {
    const lane = "if: contains(fromJSON(env.WALLETS_WITH_CRX), env.WALLET_EXTENSION)";
    const at = steps.findIndex((step) => step.startsWith("name: Cache the wallet's .crx"));
    expect(steps[at]!.split('\n').slice(1).map((line) => line.trim())).toEqual([
      lane, expect.stringMatching(/^uses: actions\/cache@[0-9a-f]{40} /), 'with:', 'path: ${{ env.WALLET_CRX_DIR }}',
      `key: wallet-crx-\${{ env.WALLET_EXTENSION }}-\${{ hashFiles('apps/cubes-frontend/${SCRIPT}') }}`,
    ]);
    expect(steps[at + 1]!.split('\n').slice(1).map((line) => line.trim())).toEqual([
      lane, 'env:', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}', `run: bash ${SCRIPT} "$WALLET_EXTENSION"`,
    ]);
    expect(steps.filter((step) => /extensions\/|WALLET_EXTENSION_DIR/.test(step))).toEqual([]);
    expect(steps.filter((step) => step.includes(`${SCRIPT} cat21wallet`))).toHaveLength(1);
  });
});

describe("the SDK's script", () => {
  let dir: string;
  let extension: string;
  let crx: string;

  /** Without a token, so nothing is ever downloaded here. */
  const stage = (wallet: string, more: Record<string, string> = {}) => {
    const { GH_TOKEN: _token, ...inherited } = process.env;
    const r = spawnSync('bash', [SCRIPT, wallet], {
      encoding: 'utf8', env: { ...inherited, WALLET_EXTENSION_DIR: extension, WALLET_CRX_DIR: crx, ...more },
    });
    return { status: r.status, out: r.stdout + r.stderr };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wallet-files-'));
    extension = join(dir, 'extension');
    crx = join(dir, 'crx');
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  it('puts the CAT-21 wallet built from source where the specs look for it, anew on every call', () => {
    const dist = join(dir, 'dist');
    mkdirSync(dist);
    for (const version of ['1.0.0', '1.0.1']) {
      writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ version }));
      expect(stage('cat21wallet', { CAT21_WALLET_LOCAL_DIST: dist }).status).toBe(0);
      expect(JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'))).toEqual({ version });
    }
  });

  it.each(withCrx)('takes no other file for %s than the pinned one', (wallet) => {
    const script = readFileSync(SCRIPT, 'utf8');
    const block = script.split(`\n  ${wallet})\n`)[1]!.split(';;')[0]!;
    const file = block.match(/ASSET_NAME="([^"]+)"/)![1]!.replace('${VERSION}', block.match(/VERSION="([^"]+)"/)![1]!);
    mkdirSync(crx);
    writeFileSync(join(crx, file), 'another file');
    expect(stage(wallet)).toEqual({ status: 1, out: 'ERROR: GH_TOKEN env var required for gh release download\n' });
    expect(existsSync(extension)).toBe(false);
  });
});
