import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';

import { parseCube } from '../../shared/ordinals/parse-cube';

/** Content type of every cube this page signs. */
const HTML = 'text/html';

/** Far above any cube: six ids, a title and a few colours. A larger transaction is not taken apart. */
const MAX_REVEAL_HEX = 40_000;

/** The cube's data between the quotes: ids, numbers and colours, nothing that could end the script it stands in. */
const PLAIN_DATA = /<script>t='[\w|.#-]*'<\/script>/;

/**
 * The cube's HTML inside each signed reveal, for previews that need no node.
 * `null` for anything that is not exactly a cube as this page builds it:
 * whoever can write to the browser's storage must not get a page of their own
 * shown here. The parser is loaded with the first reveal, most visits have none.
 */
export async function cubesInReveals(revealHexes: readonly string[]): Promise<ReadonlyMap<string, string | null>> {
  if (revealHexes.length === 0) return new Map();
  const { InscriptionParserService } = await import('ordpool-parser/dist/inscription/inscription-parser.service');
  const cubeIn = (revealHex: string): string | null => {
    if (revealHex.length > MAX_REVEAL_HEX) return null;
    try {
      const tx = Transaction.fromRaw(hex.decode(revealHex), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
      const vin = Array.from({ length: tx.inputsLength }, (_, i) =>
        ({ witness: (tx.getInput(i).finalScriptWitness ?? []).map((item) => hex.encode(item)) }));
      const [cube, ...others] = InscriptionParserService.parse({ txid: tx.id, vin });
      if (!cube || others.length > 0 || !cube.contentType?.startsWith(HTML) || cube.getContentEncoding()) return null;
      const html = new TextDecoder().decode(cube.getDataRaw());
      return parseCube(html) && PLAIN_DATA.test(html) ? html : null;
    } catch {
      // Not readable as a cube is the answer here; the list then shows no preview.
      return null;
    }
  };
  return new Map(revealHexes.map((revealHex) => [revealHex, cubeIn(revealHex)]));
}
