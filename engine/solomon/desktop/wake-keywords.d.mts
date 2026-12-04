// Types for the pure wake-keyword compiler (wake-keywords.mjs). The server imports the same compiler to refuse a
// name the wake model cannot hear before adopting it (server/src/runtime/identity-lease.ts), so the desktop's
// keyword file and the server's check can never disagree about what tokenizes.

export interface WakeVocabs {
  map?: Map<string, string>;
  vocab?: Set<string>;
  pieces?: Map<string, number>;
}

export interface WakeKeywordLine { id: string; phrase: string; tokens: string; line: string }
export interface WakeKeywordOmission { id: string; phrase: string; reason: 'untokenizable' | 'prefix_collision' }

export interface WakeKeywordBuild {
  ok: boolean;
  reason?: 'wake_untokenizable';
  lines: WakeKeywordLine[];
  omitted: WakeKeywordOmission[];
  text: string;
}

export const SEP: string;
export const CONTROL_ACTION_BY_PHRASE: Readonly<Record<'solomon_stop' | 'solomon_go_quiet' | 'solomon_stand_down', 'stop' | 'go_quiet' | 'stand_down'>>;
export function parseTokenMap(text: string): Map<string, string>;
export function parseVocab(text: string): Set<string>;
export function parseSentencepiecePieces(buffer: Uint8Array | ArrayBuffer): Map<string, number>;
export function greedyTokenizeWord(word: string, vocab: Set<string>): string[] | null;
export function unigramTokenizeWord(word: string, pieces: Map<string, number>): string[] | null;
export function tokenizeWakePhrase(phrase: string, vocabs?: WakeVocabs): string | null;
export function slugifyPhrase(phrase: string): string;
export function bareWakeName(phrase: string): string;
export function addressName(phrase: string): string;
export function canonicalAddress(text: string, phrase: string): string;
export function hasTokenPrefix(tokens: string, prefix: string): boolean;
export function buildWakeKeywordLines(phrase: string, vocabs?: WakeVocabs): WakeKeywordBuild;
