# SECURITY AUDIT OF THE ETHEREUM CONTRACTS

Audited in December 2026: the source in this folder, and the behavior of the six contracts on Ethereum mainnet. For the behavior, every case below was played through on the deployed contracts with `eth_simulateV1` (a simulation, nothing was sent). The deployed bytecode was not compared with this source byte by byte.

## RESULT

| Contract | Flaw | How bad |
|---|---|---|
| **`artisttoken.sol`** | A borrower can block `retrieveLoan`. The admin can still return the token. | **LOW** |
| **`artisttoken.sol`** | A holder who agreed to the terms cannot sell their last token through a marketplace until they revoke the agreement. | **LOW** |
| all six | A mint ticket names neither contract nor chain. | **LOW**, no effect while no signer is set |
| `genesistoken.sol`, `mosaictoken.sol`, `seatoken.sol`, `arttoken.sol`, `cubetoken.sol` | None in lending: lender and admin always get the token back. | none |

No way was found to steal a token or the ether of a contract, or to lose a lent token for good. Deployed code cannot be changed, there is no upgrade mechanism. Nothing has to be done as long as the contracts are not used.

## FLAW 1: ARTISTTOKEN, `_afterTokenTransfers`

When a holder gives away their last token, their agreement to the terms is supposed to end. The function checks the agreement of the previous holder (`from`), but then calls `agreeOrDisagreeToTermsAndConditions(false)`, which revokes the agreement of the CALLER (`msg.sender`). If the caller has no agreement, the whole transfer fails with "You have no agreement that could be revoked."

### Lending

The case: a borrower holds only the lent token and has agreed to the terms.

- `retrieveLoan` by the lender fails, unless the lender has an agreement of their own. To agree they must hold another ArtistToken.
- `retrieveLoanByAdmin` works as long as the ADMIN has an agreement. Today the admin has one. Each such rescue uses it up, so the admin agrees again before the next one.

**The way out for the admin, always available:**

1. `agreements(<admin>)`: is it `true`? If so, go to step 3.
2. `agreeOrDisagreeToTermsAndConditions(true)`. The admin must hold an ArtistToken for this, `gift` can make one.
3. `retrieveLoanByAdmin(tokenId)`. The token goes back to the lender.

The contract must not be paused: `pause()` stops returning loans, too. The borrower cannot pass a lent token on.

### Marketplace sales

Minting an ArtistToken counts as agreeing. If that holder sells their last token through a marketplace, the marketplace is the caller and has no agreement, so the sale fails. The holder calls `agreeOrDisagreeToTermsAndConditions(false)` first, then the sale works. A direct transfer by the holder always works.

### The fix, for a new deployment

In `_afterTokenTransfers`, end the agreement of the previous holder directly:

```solidity
delete agreements[from];
emit Agreement(from, false);
```

## FLAW 2: ALL CONTRACTS, MINT TICKETS

The signed ticket for `mintAllowlist` contains the address of the buyer and the number of mints, but not the contract and not the chain. If two contracts have the same signer, a ticket for one also works on the other. Only the named buyer can use it, and price and maximum supply still apply.

- With the deployed contracts: set a different signer per contract with `setSignerAddress`.
- For a new deployment: put `block.chainid` and `address(this)` into the signed message, and sign the same in the service.

## WORTH KNOWING, NOT A FLAW

- `price` is 0 after deployment. Without a signer, `setSaleStatus(true)` lets everybody mint for free, bots included. Set price and signer first, then open the sale.
- A borrower can use a lent GenesisToken or MosaicToken as a tile of a mosaic. That is intended, but each token can be a tile only once, and the lender gets it back used.

## CAN THE ARTISTTOKEN BE USED?

**Yes.** The deployed ArtistToken works for what it was built for: mint or gift a token, agree to the terms on-chain, take the agreement back, pass the token on, lend it and get it back. Minting counts as agreeing. The agreement does not travel with the token, a new holder agrees on their own.

Its flaw costs convenience, not tokens:

- **Lending:** can be switched on, if the admin knows the way out described under flaw 1. Without the admin, a lender may have to wait for the borrower.
- **Marketplaces:** holders who agreed have to take the agreement back before they sell their last token.

**It is not soulbound.** Everybody can give away, sell or lend it. That cannot be added to the deployed contract.

**For a real start, deploy a new one.** Nothing is lost by that: only token 0 exists, and it belongs to the owner of the contract. A new version contains the fix from flaw 1. If the token is meant to stay with the artist, forbid transfers and lending in the new version, then the faulty function is not needed at all.

The other five contracts can be used as they are. Set price, signer and metadata address before the sale is opened.
