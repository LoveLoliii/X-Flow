const { rows } = require('./data/colloquial.json');

function key(text) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/^#/, '')
    .replace(/[’‘]/g, "'").replace(/[!?。！？]+$/u, '').trim().replace(/\s+/g, ' ');
}

const index = new Map();
function add(word, lang, translations, gloss) {
  const id = key(word);
  if (!index.has(id)) index.set(id, { lang, translations: new Set(), gloss: '' });
  const record = index.get(id);
  for (const term of translations) record.translations.add(term);
  if (gloss && !record.gloss) record.gloss = gloss;
}

for (const [traditional, chinese, english, gloss] of rows) {
  for (const word of english) add(word, 'zh-CN', chinese, gloss);
  for (const word of [traditional, ...chinese]) add(word, 'en', english, '');
}

// Match the complete query. Substring matching could replace a literal word
// inside a species name, an idiom, or a longer search.
module.exports = function lookupColloquial(keyword) {
  return index.get(key(keyword));
};
