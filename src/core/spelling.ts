// Corrects misspelled words in the labels of the model's diagram ("Reqest",
// "GuitarHub") from the text it was made from. The add-in's port of the desktop
// app's MermaidSpelling; both read test/fixtures/textModel.json in their tests.

import words from "./words.en.json";

/** English words the model learned to write (MermaidTraining/make_words.py). */
const KNOWN = new Set<string>(words);

/** How far apart two words may be, as a share of the longer one's letters. */
const MAX_DISTANCE = 0.3;
/** For names written like GitHub, which no ordinary word is mistaken for. */
const MAX_NAME_DISTANCE = 0.34;

/** Small words are near too many others to be what a misspelled word means ("thes" is not "then"). */
const SMALL_WORDS = new Set([
  "also", "been", "does", "each", "else", "from", "have", "into", "more", "once", "only", "over",
  "some", "than", "that", "them", "then", "there", "these", "they", "this", "those", "were",
  "what", "when", "where", "which", "will", "with", "your",
]);

const ENDINGS = new Set([
  "", "s", "es", "ed", "d", "e", "ing", "er", "or", "r", "al", "ion", "ation", "ment",
  "y", "ies", "ied", "ly", "ance", "able", "ting", "ted", "ping", "ped",
]);

/**
 * The code with each word of its labels that the text does not have, but that is
 * nearly one of the text's words, replaced with that word.
 */
export function fixSpelling(text: string, code: string): string {
  const source = [...new Set(text.match(/[A-Za-z]{4,}|[ァ-ヴー]{4,}/g) ?? [])].filter((w) => !SMALL_WORDS.has(w.toLowerCase()));
  if (source.length === 0) {
    return code;
  }
  const lowerText = text.toLowerCase();
  return mapLabels(code, (label) => label
    .replace(/([ァ-ヴー]+)[A-Za-z\u0400-\u04FF]+(?: [a-z]+)*([ァ-ヴー]*)/g, (word, start: string, end: string) =>
      lowerText.includes(word.toLowerCase()) ? word : fillKatakana(start, end, source) ?? word)
    .replace(/[A-Za-z]{4,}|[ァ-ヴー]{3,}/g, (word) => correct(word, source, lowerText)));
}

/**
 * The text's katakana word that starts and ends so, when there is just one: the model
 * sometimes slips into letters inside a word ("プrintサーバー" for プリントサーバー).
 */
function fillKatakana(start: string, end: string, source: string[]): string | undefined {
  const found = source.filter((w) => w.length > start.length + end.length && w.startsWith(start) && w.endsWith(end));
  return found.length === 1 ? found[0] : undefined;
}

function correct(word: string, source: string[], lowerText: string): string {
  const w = word.toLowerCase();
  if (lowerText.includes(w) || KNOWN.has(w)) {
    return word;
  }
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of source) {
    const c = candidate.toLowerCase();
    // The first letter is rarely wrong, and this keeps a word of another script out.
    if (c[0] !== w[0] || sameStem(w, c)) continue;
    const distance = editDistance(w, c) / Math.max(w.length, c.length);
    if (distance <= (isName(candidate) ? MAX_NAME_DISTANCE : MAX_DISTANCE) && distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  if (best === undefined) {
    return word;
  }
  if (isName(best)) {
    return best;
  }
  const first = word[0] === w[0] ? best[0].toLowerCase() : best[0].toUpperCase();
  return first + best.slice(1);
}

/** A capital after the first letter: GitHub, HTTPS. */
const isName = (word: string) => /^.+[A-Z]/.test(word);

/** Two forms of one word (approve, approval): neither is a misspelling of the other. */
function sameStem(a: string, b: string): boolean {
  let shared = 0;
  while (shared < a.length && a[shared] === b[shared]) shared++;
  return shared >= 3 && ENDINGS.has(a.slice(shared)) && ENDINGS.has(b.slice(shared));
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

const SETTING = /^\s*(?:dateFormat|axisFormat|excludes|includes|tickInterval|todayMarker|weekday)\b/;

/** Applies f to what a reader sees of the code, not to ids and keywords. */
function mapLabels(code: string, f: (label: string) => string): string {
  const lines = code.split("\n");
  const header = lines[0].trim();
  const map = header.startsWith("sequenceDiagram")
    ? (line: string) => line.replace(
        /^(\s*(?:participant|actor)\s+\S+\s+as\s+|\s*(?:alt|else|opt|loop|par|and|critical|break)\s+|[^:]*:)(.*)$/,
        (_, start: string, label: string) => start + f(label))
    : header.startsWith("gantt")
      ? (line: string) => SETTING.test(line) ? line : line.replace(
          /^(\s*(?:title|section)\s+)(.*)$|^([^:]*)(:.*)$/,
          (_, start?: string, label?: string, task?: string, rest?: string) =>
            start !== undefined ? start + f(label ?? "") : f(task ?? "") + rest)
      : (line: string) => line.replace(/"[^"]*"/g, f);
  return [lines[0], ...lines.slice(1).map(map)].join("\n");
}
