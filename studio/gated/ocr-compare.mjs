// Compare two local page readers on the same held-out pages. Neither reader is
// given the answer key; a reader error counts as omitted answers, not a skipped page.
import { scorePage } from '../../proof/visionpsy2/scoring.mjs';

export async function compareReaders({ pages, readers }) {
  const names = Object.keys(readers ?? {});
  if (names.length !== 2 || !Array.isArray(pages) || !pages.length || pages.length > 200) throw Error('OCR_COMPARISON_NEEDS_TWO_READERS');
  const totals = {};
  for (const name of names) {
    const sum = { questions: 0, correct: 0, inventions: 0, readerErrors: 0 };
    for (const { image, gold } of pages) {
      let answers = [];
      try { answers = await readers[name]({ pageId: gold.pageId, image, questions: gold.items.map(({ id, question }) => ({ id, question })) }); }
      catch { sum.readerErrors += 1; }
      let score;
      try { score = scorePage(gold, answers); } catch { sum.readerErrors += 1; score = scorePage(gold, []); }
      sum.questions += gold.items.length; sum.correct += score.accuracy; sum.inventions += score.inventions;
    }
    totals[name] = sum;
  }
  const [a, b] = names, better = totals[a].correct === totals[b].correct ? null : totals[a].correct > totals[b].correct ? a : b;
  return { schema: 'kingmaker.ocr-comparison/1', pages: pages.length, totals, moreCorrect: better, generalQualityProven: false };
}
