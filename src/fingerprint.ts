/** How many characters from the start of a line, not counting spaces and tabs, go into its hash. */
const BLOCK_SIZE = 100;
const MULTIPLIER = 37;
const WORD = 2 ** 32;
/** What the multiplier has grown to once a character leaves the block, as two 32-bit halves. */
const LEAVING = BigInt.asUintN(64, BigInt(MULTIPLIER) ** BigInt(BLOCK_SIZE));
const [LEAVING_HIGH, LEAVING_LOW] = [Number(LEAVING >> 32n), Number(LEAVING & 0xffffffffn)];

const [TAB, LF, CR, SPACE, END] = [9, 10, 13, 32, 0xffff];

/**
 * The `primaryLocationLineHash` of every line, first line first.
 *
 * GitHub's `upload-sarif` action computes these itself and warns about every result that says otherwise, so this
 * follows `src/fingerprints.ts` of github/codeql-action to the letter: a rolling 64-bit hash of the text from each
 * line on, and a count that tells lines with the same hash apart.
 */
export function lineHashes(text: string): string[] {
  const hashes: string[] = [];
  const seen = new Map<string, number>();
  const block = new Array<number>(BLOCK_SIZE).fill(0);
  /** Whether the character at the same place in the block starts a line that has no hash yet. */
  const startsLine = new Array<boolean>(BLOCK_SIZE).fill(false);
  let [high, low, index] = [0, 0, 0];

  const settle = (): void => {
    if (!startsLine[index]) return;
    startsLine[index] = false;
    const hash = high > 0 ? high.toString(16) + low.toString(16).padStart(8, '0') : low.toString(16);
    const count = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, count);
    hashes.push(`${hash}:${count}`);
  };
  const add = (character: number): void => {
    const leaving = block[index]!;
    block[index] = character;
    const sum = low * MULTIPLIER + character - LEAVING_LOW * leaving;
    const carry = Math.floor(sum / WORD);
    low = sum - carry * WORD;
    const highSum = high * MULTIPLIER + carry - LEAVING_HIGH * leaving;
    high = highSum - Math.floor(highSum / WORD) * WORD;
    index = (index + 1) % BLOCK_SIZE;
  };

  let atLineStart = true;
  let afterCr = false;
  for (let position = 0; position <= text.length; position++) {
    const character = position < text.length ? text.charCodeAt(position) : END;
    const isSkipped = character === SPACE || character === TAB || (afterCr && character === LF);
    afterCr = character === CR;
    if (isSkipped) continue;
    settle();
    startsLine[index] = atLineStart;
    atLineStart = character === LF || character === CR;
    add(character === CR ? LF : character);
  }
  for (let rest = 0; rest < BLOCK_SIZE; rest++) {
    settle();
    add(0);
  }
  return hashes;
}
