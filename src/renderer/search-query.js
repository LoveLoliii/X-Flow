// Builds the X search query for the 热门 feed: the keyword (plus its
// translations in other languages) and the usual filter operators.
(function (root) {
  'use strict';

  function keywordSearchQuery(filters) {
    const aliases = filters.translateKeyword !== false && Array.isArray(filters.keywordAliases) ? filters.keywordAliases : [];
    const terms = [filters.keyword, ...aliases]
      .filter(Boolean);
    const unique = [];
    const seen = new Set();
    for (const term of terms) {
      const text = term.replace(/\s+/g, ' ').trim();
      const key = text.toLowerCase();
      if (!text || seen.has(key)) continue;
      seen.add(key);
      // A phrase has to stay together, otherwise "machine learning" would
      // become two independent OR terms.
      unique.push(/\s/.test(text) ? `"${text.replace(/"/g, '')}"` : text);
    }
    if (unique.length <= 1) return unique[0] || '';
    return `(${unique.join(' OR ')})`;
  }

  function hotQuery(filters) {
    return [keywordSearchQuery(filters), filters.nativeVideo && 'filter:native_video',
      filters.minLikes && `min_faves:${filters.minLikes}`,
      filters.until && `until:${filters.until}`, filters.since && `since:${filters.since}`]
      .filter(Boolean).join(' ');
  }

  const api = { keywordSearchQuery, hotQuery };
  root.XFlowQuery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
