// W4 shared text utilities: deterministic tokenization, light stemming,
// edit-distance typo tolerance. Zero dependencies, offline, tiny-brain safe.
'use strict';

const STOPWORDS = new Set(('a an the i me my we our you your he she it its they them this that these those ' +
  'am is are was were be been being have has had do does did can could will would should may might ' +
  'to of for on in at by with from and or but if then so as just like really very please hey hi ' +
  'want need get got make made thing things stuff one two some any all out up down over about into ' +
  'tell let lets know dont cant wont im ive ill youre whats thats there here what when where who why how ' +
  'gonna wanna kinda sorta yeah ok okay').split(' '));

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s]+/)
    .map(t => t.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}

// Light suffix stemmer: enough for matching, deliberately conservative.
function stem(t) {
  if (t.length > 5 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 4 && t.endsWith('es')) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

function contentTokens(text) {
  const out = [];
  for (const raw of tokenize(text)) {
    if (STOPWORDS.has(raw)) continue;
    out.push({ raw, stem: stem(raw) });
  }
  return out;
}

function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 99;
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[m][n];
}

module.exports = { tokenize, stem, contentTokens, levenshtein, STOPWORDS };
