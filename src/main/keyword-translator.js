// Expands a filter keyword into the same concept in the languages the feed
// is likely to be posted in, so one keyword can match content written in any
// of them (Chinese, English, Japanese, Korean, French, Spanish, Portuguese,
// German). Uses Google's public translate endpoint through the app session,
// which already carries the configured proxy.
const TARGET_LANGS = ['en', 'zh-CN', 'ja', 'ko', 'fr', 'es', 'pt', 'de'];
const { slangTerms, clarifySlang } = require('./search-slang');
const REQUEST_TIMEOUT_MS = 4000;
const cache = new Map();

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function parseTranslation(json) {
  if (!Array.isArray(json) || !Array.isArray(json[0])) return '';
  return json[0]
    .map(segment => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
    .join('')
    .trim();
}

async function translateOne(session, keyword, lang) {
  const params = new URLSearchParams({
    client: 'gtx', sl: 'auto', tl: lang, dt: 't', q: keyword,
  });
  const res = await session.fetch(`https://translate.googleapis.com/translate_a/single?${params}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`translate ${lang} HTTP ${res.status}`);
  return parseTranslation(JSON.parse(await res.text()));
}

async function expandKeyword(session, keyword) {
  const text = normalize(keyword);
  if (!text) return [];
  if (cache.has(text)) return cache.get(text);

  const local = slangTerms(keyword);
  const phrase = clarifySlang(keyword.trim());
  const settled = local ? [] : await Promise.allSettled(TARGET_LANGS.map(lang => translateOne(session, phrase, lang)));
  const seen = new Set([text]);
  const aliases = [];
  const translations = local || settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  for (const translation of translations) {
    const key = normalize(translation);
    if (!translation || seen.has(key)) continue;
    seen.add(key);
    aliases.push(translation);
  }

  if (local || settled.every(result => result.status === 'fulfilled' && result.value)) cache.set(text, aliases);
  return aliases;
}

module.exports = { expandKeyword, TARGET_LANGS };
