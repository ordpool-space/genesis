import { Network } from 'ordpool-sdk';

import { contentScanOf, networkOf } from './app.config';
import { environment } from '../environments/environment';
import { environment as regtestEnvironment } from '../environments/environment.regtest';
import { environment as prodEnvironment } from '../environments/environment.prod';
import { environment as centralEnvironment } from '../environments/environment.central';

describe('networkOf', () => {
  it('reads regtest from the declared field', () => {
    expect(networkOf({ network: 'regtest' })).toBe(Network.Regtest);
  });

  it('reads mainnet from the declared field', () => {
    expect(networkOf({ network: 'mainnet' })).toBe(Network.Mainnet);
  });

  // Separate build targets; nothing else compares them.
  it('gives each shipped environment the chain it declares', () => {
    expect(networkOf(regtestEnvironment)).toBe(Network.Regtest);
    expect(networkOf(environment)).toBe(Network.Mainnet);
    expect(networkOf(prodEnvironment)).toBe(Network.Mainnet);
  });

  it('treats an unrecognised value as mainnet, never as regtest', () => {
    // Mainnet is the safe fallback: regtest mode on mainnet would hand a user
    // an address their chain cannot pay.
    expect(networkOf({ network: '' as 'mainnet' })).toBe(Network.Mainnet);
  });
});

describe('contentScanOf', () => {
  it('on mainnet names only the network: the rare palindrome check is always on there', () => {
    expect(contentScanOf({ network: 'mainnet' })).toEqual({ network: Network.Mainnet });
    // A stray regtest-style field does not turn mainnet's check off.
    expect(contentScanOf({ network: 'mainnet', rarePalindromes: 'off' })).toEqual({ network: Network.Mainnet });
  });

  it('on regtest carries the environment\'s on or off', () => {
    expect(contentScanOf({ network: 'regtest', rarePalindromes: 'off' })).toEqual({ network: Network.Regtest, rarePalindromes: 'off' });
    expect(contentScanOf({ network: 'regtest', rarePalindromes: 'on' })).toEqual({ network: Network.Regtest, rarePalindromes: 'on' });
  });

  it('refuses a regtest build that states neither', () => {
    expect(() => contentScanOf({ network: 'regtest' })).toThrow("a regtest build must set rarePalindromes to 'on' or 'off' (got undefined)");
  });

  it('gives each shipped environment the setting of its chain', () => {
    expect(contentScanOf(environment)).toEqual({ network: Network.Mainnet });
    expect(contentScanOf(prodEnvironment)).toEqual({ network: Network.Mainnet });
    // The regtest stack file this machine wrote says 'off' unless CUBES_RARE_PALINDROMES=on.
    expect(contentScanOf(regtestEnvironment as { network: 'regtest'; rarePalindromes: 'on' | 'off' }).network).toBe(Network.Regtest);
  });
});

describe('every shipped environment', () => {
  // Each build configuration's environment, by the file angular.json swaps in.
  const shipped = {
    'environment.ts': environment,
    'environment.prod.ts': prodEnvironment,
    'environment.regtest.ts': regtestEnvironment,
    'environment.central.ts': centralEnvironment,
  } as Record<string, { network?: unknown; rarePalindromes?: unknown }>;

  for (const [file, env] of Object.entries(shipped)) {
    it(`${file} declares its chain and a content-scan setting for it`, () => {
      // networkOf reads anything else as mainnet, so a missing field would pass silently there.
      expect(['mainnet', 'regtest']).toContain(env.network);
      expect(() => contentScanOf(env as { network: 'mainnet' | 'regtest'; rarePalindromes?: 'on' | 'off' })).not.toThrow();
    });
  }
});
