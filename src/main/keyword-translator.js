// Expands a filter keyword into the same concept in the languages the feed
// is likely to be posted in, so one keyword can match content written in any
// of them (Chinese, English, Japanese, Korean, French, Spanish, Portuguese,
// German). Uses Google's public translate endpoint through the app session,
// which already carries the configured proxy.
const TARGET_LANGS = ['en', 'zh-CN', 'ja', 'ko', 'fr', 'es', 'pt', 'de'];
// Slang search terms are authored in this order; the extra variants some
// entries carry (e.g. GOAT) belong to no single language.
const SLANG_LANGS = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es', 'pt', 'de'];
const { slangTerms, clarifySlang } = require('./search-slang');
const lookupColloquial = require('./colloquial-dictionary');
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

function selectLangs(languages) {
  if (!Array.isArray(languages) || languages.length === 0) return [];
  const wanted = new Set(languages);
  return TARGET_LANGS.filter(lang => wanted.has(lang));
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

async function expandKeyword(session, keyword, languages = TARGET_LANGS) {
  const text = normalize(keyword);
  if (!text) return [];
  const langs = selectLangs(languages);
  if (!langs.length) return [];

  const cacheKey = `${text}|${langs.join(',')}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const local = slangTerms(keyword);
  const entry = lookupColloquial(keyword);
  const remaining = langs.filter(lang => lang !== entry?.lang);
  const translations = entry && langs.includes(entry.lang) ? [...entry.translations].slice(0, 4) : [];
  let cacheable = true;
  if (local) {
    const allSelected = langs.length === TARGET_LANGS.length;
    translations.push(...local.filter((term, index) => {
      if (!term) return false;
      if (index < SLANG_LANGS.length) return remaining.includes(SLANG_LANGS[index]);
      return allSelected;
    }));
  } else {
    const phrase = entry?.gloss || clarifySlang(keyword.trim());
    const settled = await Promise.allSettled(remaining.map(lang => translateOne(session, phrase, lang)));
    translations.push(...settled.filter(result => result.status === 'fulfilled').map(result => result.value));
    // A partial outage must not be cached: the next search retries it.
    cacheable = settled.every(result => result.status === 'fulfilled' && result.value);
  }

  const seen = new Set([text]);
  const aliases = [];
  for (const translation of translations) {
    const key = normalize(translation);
    if (!translation || seen.has(key)) continue;
    seen.add(key);
    aliases.push(translation);
  }

  if (cacheable) cache.set(cacheKey, aliases);
  return aliases;
}

module.exports = { expandKeyword, TARGET_LANGS };
