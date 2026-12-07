const token = /^[a-z0-9][a-z0-9._/-]{0,127}$/;
const version = /^[a-z0-9][a-z0-9._+-]{0,63}$/i;
const digest = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;

function strings(value, pattern) {
  return Array.isArray(value) && value.length <= 32
    && value.every(item => typeof item === 'string' && pattern.test(item))
    && new Set(value).size === value.length;
}

/** A runtime declaration is descriptive data. It grants no authority. */
export function readSkillDeclaration(entry) {
  const d = entry?.declaration;
  if (d?.schema !== 'ronin.skill-declaration/1'
      || typeof d.id !== 'string' || !token.test(d.id) || d.id !== entry.id
      || typeof d.version !== 'string' || !version.test(d.version)
      || typeof d.sha256 !== 'string' || !digest.test(d.sha256) || d.sha256 !== entry.sha256
      || typeof d.sourceRepo !== 'string' || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(d.sourceRepo)
      || typeof d.sourceCommit !== 'string' || !commit.test(d.sourceCommit)
      || typeof d.license !== 'string' || !/^[a-z0-9][a-z0-9.+-]{0,63}$/i.test(d.license)
      || !d.requests || typeof d.requests !== 'object' || Array.isArray(d.requests)
      || Object.keys(d.requests).length === 0 || Object.keys(d.requests).length > 32
      || Object.entries(d.requests).some(([lang, phrases]) =>
        !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang)
        || !Array.isArray(phrases) || !phrases.length || phrases.length > 24
        || phrases.some(phrase => typeof phrase !== 'string' || !phrase.trim() || phrase.length > 240))
      || typeof d.requires?.weightsClass !== 'string' || !token.test(d.requires.weightsClass)
      || typeof d.requires?.softwareLevel !== 'string' || !version.test(d.requires.softwareLevel)
      || !strings(d.requires.dependencies, token)
      || !['read', 'write', 'touch'].every(key => strings(d.permissions?.[key], token))) {
    return null;
  }
  return d;
}


/** Rank declaration phrases without treating the catalog as an authorization source. */
export function rankSkillMethods(entries, request, { requireDeclaration = true, scoreMethod }) {
  return entries.flatMap((entry) => {
      const declaration = requireDeclaration ? readSkillDeclaration(entry) : null;
      if (requireDeclaration && !declaration) return [];
      const variants = declaration ? Object.values(declaration.requests).flat() : [entry.title ?? entry.id];
      const relevance = Math.max(...variants.map(title => scoreMethod({
        id: declaration ? '' : entry.id, title,
        domain: declaration ? null : entry.domain ?? null,
        inputKeys: declaration ? [] : entry.inputKeys ?? [],
      }, request)));
      return [{ entry, declaration, relevance }];
    }).sort((a, b) => b.relevance - a.relevance || (b.entry.quality?.score ?? 0) - (a.entry.quality?.score ?? 0));
}

/** Query the shipped catalog using the same coverage rule as method intake. */
export async function lookupBundledSkill(request) {
  const { readFile } = await import('node:fs/promises');
  const { METHODS_INDEX_URL, normalizeMethodsIndex } = await import('./brain-library.mjs');
  const { scoreMethod, COVERAGE_MIN_RELEVANCE } = await import('./execution-loop.mjs');
  const catalog = JSON.parse(await readFile(METHODS_INDEX_URL, 'utf8'));
  normalizeMethodsIndex(catalog);
  const ranked = rankSkillMethods(catalog.methods, request, { scoreMethod });
  const best = ranked[0];
  const hit = best && best.relevance >= COVERAGE_MIN_RELEVANCE;
  return {
    status: hit ? 'hit' : 'miss',
    source: METHODS_INDEX_URL.href,
    declarationsChecked: ranked.length,
    match: hit ? best.entry.id : null,
    relevance: best?.relevance ?? 0,
    threshold: COVERAGE_MIN_RELEVANCE,
  };
}
