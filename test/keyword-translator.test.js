const test = require('node:test');
const assert = require('node:assert/strict');
const { expandKeyword, TARGET_LANGS } = require('../src/main/keyword-translator');
const { hotQuery } = require('../src/renderer/search-query');

test('known slang uses local search terms and keeps the original spelling in the query', async () => {
  const offline = { fetch() { throw new Error('unexpected network request'); } };
  for (const [keyword, expected] of [['#ＮｏＣａｐ！', '真没吹牛'], ['吃瓜群眾', 'here for the drama'], ['spill the tea', '爆八卦']]) {
    const aliases = await expandKeyword(offline, keyword);
    assert.ok(aliases.includes(expected));
    assert.ok(hotQuery({ keyword, keywordAliases: aliases }).includes(keyword));
    assert.ok(!hotQuery({ keyword, keywordAliases: aliases, translateKeyword: false }).includes(expected));
  }
});

test('compound queries retain their subject and literal phrases stay intact', async () => {
  for (const [keyword, phrase] of [['篮球社死现场', '篮球非常尴尬的瞬间'], ['no cap on spending', 'no cap on spending'], ['下河摸鱼', '下河摸鱼']]) {
    const requests = [];
    await expandKeyword({ async fetch(url) {
      requests.push(new URL(url).searchParams.get('q'));
      return { ok: true, text: async () => JSON.stringify([[[phrase]]]) };
    } }, keyword);
    assert.deepEqual(requests, TARGET_LANGS.map(() => phrase));
  }
});

test('a partial translation outage can recover on the next search', async () => {
  let fail = true;
  const session = { async fetch(url) {
    const lang = new URL(url).searchParams.get('tl');
    if (fail && lang === 'ja') throw new Error('timeout');
    return { ok: true, text: async () => JSON.stringify([[[lang]]]) };
  } };
  assert.ok(!(await expandKeyword(session, '秋日风景')).includes('ja'));
  fail = false;
  assert.ok((await expandKeyword(session, '秋日风景')).includes('ja'));
});
