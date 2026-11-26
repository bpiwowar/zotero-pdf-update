/**
 * Token sequence alignment (patience/histogram-style diff).
 *
 * Returns, for each token of `a`, the index of the matched token of `b`
 * (or -1). Matches are monotonic (the result is a common subsequence).
 *
 * Unique tokens common to both ranges are used as anchors (longest
 * increasing subsequence), the algorithm then recurses between anchors.
 * Small gaps without unique anchors are aligned with a plain LCS.
 */

const MAX_LCS_CELLS = 2_000_000;

export function alignTokens(a: string[], b: string[]): Int32Array {
  const map = new Int32Array(a.length).fill(-1);
  // Intern the tokens so that comparisons are cheap
  const ids = new Map<string, number>();
  const intern = (t: string) => {
    let id = ids.get(t);
    if (id === undefined) {
      id = ids.size;
      ids.set(t, id);
    }
    return id;
  };
  const A = Int32Array.from(a, intern);
  const B = Int32Array.from(b, intern);

  // Explicit stack to avoid deep recursion on long documents
  const stack: [number, number, number, number][] = [
    [0, A.length, 0, B.length],
  ];
  while (stack.length) {
    let [a0, a1, b0, b1] = stack.pop()!;
    // Common prefix / suffix
    while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) map[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) map[--a1] = --b1;
    if (a0 >= a1 || b0 >= b1) continue;

    const anchors = uniqueAnchors(A, a0, a1, B, b0, b1);
    if (anchors.length) {
      let pa = a0;
      let pb = b0;
      for (const [i, j] of anchors) {
        map[i] = j;
        stack.push([pa, i, pb, j]);
        pa = i + 1;
        pb = j + 1;
      }
      stack.push([pa, a1, pb, b1]);
    } else if ((a1 - a0) * (b1 - b0) <= MAX_LCS_CELLS) {
      lcs(A, a0, a1, B, b0, b1, map);
    }
    // else: too large and no anchors — leave unaligned
  }
  return map;
}

/** Tokens occurring once in A[a0:a1] and once in B[b0:b1], LIS-filtered */
function uniqueAnchors(
  A: Int32Array,
  a0: number,
  a1: number,
  B: Int32Array,
  b0: number,
  b1: number,
): [number, number][] {
  // count: token → [countA, posA, countB, posB]
  const info = new Map<number, [number, number, number, number]>();
  for (let i = a0; i < a1; i++) {
    const e = info.get(A[i]);
    if (e) e[0]++;
    else info.set(A[i], [1, i, 0, -1]);
  }
  for (let j = b0; j < b1; j++) {
    const e = info.get(B[j]);
    if (e) {
      e[2]++;
      e[3] = j;
    }
  }
  const pairs: [number, number][] = [];
  for (const [ca, pa, cb, pb] of info.values()) {
    if (ca === 1 && cb === 1) pairs.push([pa, pb]);
  }
  if (!pairs.length) return pairs;
  pairs.sort((x, y) => x[0] - y[0]);
  return longestIncreasing(pairs);
}

/** Longest increasing subsequence on the second component */
function longestIncreasing(pairs: [number, number][]): [number, number][] {
  const tails: number[] = []; // index into pairs
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    const v = pairs[k][1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const out: [number, number][] = [];
  let k = tails.length ? tails[tails.length - 1] : -1;
  while (k >= 0) {
    out.push(pairs[k]);
    k = prev[k];
  }
  return out.reverse();
}

function lcs(
  A: Int32Array,
  a0: number,
  a1: number,
  B: Int32Array,
  b0: number,
  b1: number,
  map: Int32Array,
) {
  const n = a1 - a0;
  const m = b1 - b0;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        A[a0 + i] === B[b0 + j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[a0 + i] === B[b0 + j]) {
      map[a0 + i] = b0 + j;
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
}
