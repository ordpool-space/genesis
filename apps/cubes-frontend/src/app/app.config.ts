import { provideHttpClient } from '@angular/common/http';
import { ApplicationConfig, inject, provideAppInitializer, provideZonelessChangeDetection } from '@angular/core';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { Cat21SdkConfig, Cat21Service, Network, StorageLike, UtxoContentScanner, WalletService } from 'ordpool-sdk';

import { environment } from '../environments/environment';
import { SignedRevealsService } from './services/signed-reveals.service';
import { ORDINAL_ROUTES } from './ordinal.routes';
import { bitcoinNetwork, cat21Config } from './shared/sdk-tokens';

/**
 * The chain the app builds addresses for. A function, not an inline
 * expression, so the regtest branch is testable: nothing else takes it.
 */
export function networkOf(env: { network: 'mainnet' | 'regtest' }): Network {
  return env.network === 'regtest' ? Network.Regtest : Network.Mainnet;
}

/**
 * The SDK's content-scan setting for that chain, which decides whether rare
 * palindrome sats count as rare sats (ordpool-sdk docs/sat-palindrome-mapping.md).
 * On mainnet the check is always on and the setting names only the network. On
 * regtest the environment states 'on' or 'off', with no default: palindromes
 * sit close together on regtest's short sat numbers, so most lanes keep the
 * check off and the lane that tests the warning turns it on. The SDK throws
 * when the setting's network differs from the one the service runs on.
 */
export function contentScanOf(env: { network: 'mainnet' | 'regtest'; rarePalindromes?: 'on' | 'off' }): Cat21SdkConfig['contentScan'] {
  if (networkOf(env) === Network.Mainnet) return { network: Network.Mainnet };
  if (env.rarePalindromes !== 'on' && env.rarePalindromes !== 'off') {
    throw new Error(`a regtest build must set rarePalindromes to 'on' or 'off' (got ${String(env.rarePalindromes)})`);
  }
  return { network: Network.Regtest, rarePalindromes: env.rarePalindromes };
}

/**
 * Thin adapter over the browser's localStorage that satisfies the
 * SDK's `StorageLike` contract. WalletService persists
 * LAST_CONNECTED_WALLET through this so a session survives reloads.
 */
const browserLocalStorage: StorageLike = {
  getValue: (key) => localStorage.getItem(key),
  setValue: (key, value) => localStorage.setItem(key, value),
  removeItem: (key) => localStorage.removeItem(key),
};


export const appConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideHttpClient(),
    provideAnimationsAsync(),

    // The SDK is framework-agnostic: its services are plain classes taking
    // config in the constructor. These app-local tokens carry cubes-frontend's
    // concrete config; the useFactory providers below construct the SDK
    // classes as root singletons, so call sites keep injecting the class.
    { provide: bitcoinNetwork, useValue: networkOf(environment) },
    // cat21ApiUrl is unused by the inscribe flow but the config token
    // is required by Cat21Service's constructor. mempoolApiUrl comes
    // from environment.ts so regtest e2e can point at local electrs
    // (localhost:3010) instead of api.ordpool.space. The workspace
    // HARD RULE bans direct mempool.space calls; nothing here hits it.
    // The two ord URLs feed the SDK's UtxoContentScanner (funding-safety
    // content scan: `${ordApiUrl}/output/<op>` + `${cat21OrdApiUrl}/output/<op>`).
    // Sourced from environment.ts so regtest e2e can point them at a local
    // ord/stub that resolves regtest outpoints; prod/dev keep ord.ordpool.space
    // + ord.cat21.space.
    // `satisfies`: a `useValue` is not type-checked against its token, so a
    // field the SDK adds would otherwise go missing until runtime.
    { provide: cat21Config, useValue: {
      mempoolApiUrl: environment.mempoolApiUrl,
      cat21ApiUrl: 'https://backend2.cat21.space',
      ordApiUrl: environment.ordApiUrl,
      cat21OrdApiUrl: environment.cat21OrdApiUrl,
      contentScan: contentScanOf(environment),
    } satisfies Cat21SdkConfig },
    // The SDK's stateful classes are plain (no @Injectable): registered here
    // as root singletons, constructed from the tokens above.
    { provide: Cat21Service, useFactory: () => new Cat21Service(inject(cat21Config), inject(bitcoinNetwork)) },
    { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(inject(cat21Config)) },
    { provide: WalletService, useFactory: () => new WalletService({ storage: browserLocalStorage, network: inject(bitcoinNetwork) }) },
    // Beside the start-up, never in its way: a mint whose page was closed too early is finished now.
    provideAppInitializer(() => {
      inject(SignedRevealsService).sendMissing()
        .catch((err: unknown) => console.error('[cubes] stored signed transactions could not be checked:', err));
    }),
    provideRouter(
      ORDINAL_ROUTES,
      withComponentInputBinding(),
      // Scrolling is CustomScrollService's job: the minted-cubes list keeps
      // its order and page in the query string, and the router's own
      // restoration would scroll to the top on every one of those navigations.
      withInMemoryScrolling({
        scrollPositionRestoration: 'disabled',
        anchorScrolling: 'disabled'
      })
    ),
  ],
};
