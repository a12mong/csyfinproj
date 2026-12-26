/**
 * A frame number read from a photo can have a wrong character. The label on the
 * bike is right, so a number from the paper that no bike has is compared with
 * the bikes the paper doesn't seem to have.
 */

/** More differing characters than this is another bike, not a misread photo. */
const MISREAD_LIMIT = 2;

/** How many characters differ between two frame numbers of the same length; otherwise Infinity. */
export function differingCharacters(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let count = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++;
  return count;
}

/**
 * Which bike each misread number belongs to (read → real). Bikes made on one day
 * have numbers that look alike, so two numbers belong together only when each is
 * closer to the other than to anything else that is left.
 */
export function matchMisread(read: string[], real: string[]): Map<string, string> {
  const found = new Map<string, string>();
  let near = [...new Set(read)].flatMap((r) =>
    [...new Set(real)]
      .map((b) => ({ read: r, real: b, differs: differingCharacters(r, b) }))
      .filter((pair) => pair.differs <= MISREAD_LIMIT)
  );
  for (;;) {
    const sure = near.filter((pair) =>
      near.every(
        (other) =>
          other === pair || (other.read !== pair.read && other.real !== pair.real) || other.differs > pair.differs
      )
    );
    if (sure.length === 0) return found;
    for (const pair of sure) found.set(pair.read, pair.real);
    // With those gone, others may have only one candidate left
    const taken = new Set(found.values());
    near = near.filter((pair) => !found.has(pair.read) && !taken.has(pair.real));
  }
}

/**
 * Numbers on a new photo that are no new bikes. Every page lists bikes of its
 * own, so a number that is listed already means the same page was photographed
 * again: one that is close to a listed number is then that bike, read differently.
 */
export function readAgain(read: string[], listed: string[]): Set<string> {
  if (!read.some((c) => listed.includes(c))) return new Set();
  return new Set(
    matchMisread(
      read.filter((c) => !listed.includes(c)),
      listed.filter((c) => !read.includes(c))
    ).keys()
  );
}

/**
 * How many characters were read wrongly, left out or added between two numbers.
 * Used to put the likely bikes first when staff choose, never to choose for them.
 */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length]!;
}

/** Whether one number can be the other, read wrongly. */
export const nearlySame = (a: string, b: string): boolean => editDistance(a, b) <= MISREAD_LIMIT;
