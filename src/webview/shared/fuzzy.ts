// Fuzzy ranking for the quick actions palette, after cmdk's command-score: matches that run on
// or start a word rank above scattered letters.

/** 0 = no match, 1 = perfect. Every typed word must match. */
export function fuzzyScore(text: string, query: string): number {
  const haystack = text.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  let total = 1;
  for (const word of words) {
    const score = wordScore(haystack, word);
    if (!score) {
      return 0;
    }
    total *= score;
  }
  return total;
}

const isBoundary = (text: string, i: number) => i === 0 || /[\s\-_/\\.:：·()（）[\]"'，、]/.test(text[i - 1]);

function wordScore(text: string, word: string): number {
  let best = 0;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const score = (at === 0 ? 1 : isBoundary(text, at) ? 0.95 : 0.8) * (0.9 + (0.1 * word.length) / text.length);
    best = Math.max(best, score);
  }
  if (best || word.length < 2) {
    return best;
  }
  // Letters in order: each jump costs, jumps to the start of a word cost less.
  let score = 0.6;
  let from = 0;
  for (let k = 0; k < word.length; k++) {
    const at = text.indexOf(word[k], from);
    if (at < 0) {
      return 0;
    }
    if (k > 0 && at !== from) {
      score *= isBoundary(text, at) ? 0.85 : 0.5;
    }
    from = at + 1;
  }
  return score > 0.02 ? score : 0;
}
