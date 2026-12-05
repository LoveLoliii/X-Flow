// Only the lookup column selects a meaning. A broad translation such as
// "gossip" or "尴尬" must not trigger the reverse expansion.
// Search terms are ordered zh, en, ja, ko, fr, es, pt, de.
const entries = [
  [['笑死', '笑死我了', '笑不活了', '笑不活了家人们', 'xswl', 'lmao', 'lmfao', 'rofl', '爆笑'],
    ['笑死我了', 'LMAO', '爆笑', '빵 터짐', 'mdr', 'me parto de risa', 'morri de rir', 'ich lach mich kaputt']],
  [['吃瓜', '吃瓜群众', '吃瓜群眾', '围观吃瓜', '圍觀吃瓜'],
    ['吃瓜', 'here for the drama', '野次馬', '팝콘각', 'je sors le pop-corn', 'aquí por el chisme', 'aqui pela fofoca', 'ich hol schon mal Popcorn']],
  [['spill the tea', 'spilling the tea', 'spillthetea', '爆八卦'],
    ['爆八卦', 'spill the tea', '裏話を暴露', '썰 풀기', 'balance les potins', 'cuenta el chisme', 'conta a fofoca', 'pack aus']],
  [['社死', '社死现场', '社死現場', '社死瞬间', '社死瞬間'],
    ['社死现场', 'embarrassing moments', '恥ずかしすぎる瞬間', '흑역사', 'moment gênant', 'momento vergonzoso', 'momento constrangedor', 'peinlicher Moment']],
  [['上班摸鱼', '上班摸魚', '摸鱼', '摸魚', 'slacking off at work'],
    ['上班摸鱼', 'slacking off at work', '仕事をサボる', '월급 루팡', 'glander au boulot', 'escaquearse en el trabajo', 'enrolando no trabalho', 'auf der Arbeit faulenzen']],
  [['嗑cp', '磕cp', '嗑西皮', '磕西皮'],
    ['嗑CP', 'shipping a couple', '推しカプ', '커플링', 'shipper un couple', 'shippear una pareja', 'shippar um casal', 'ein Paar shippen']],
  [['名场面', '名場面', 'iconic moment'],
    ['名场面', 'iconic moment', '名シーン', '명장면', 'scène culte', 'momento icónico', 'momento icônico', 'legendäre Szene']],
  [['整活', '整活儿', '整活兒'],
    ['整活', 'goofy antics', 'ネタ動画', '웃긴 장난', 'pitreries', 'payasadas', 'palhaçadas', 'Blödelei']],
  [['泪目', '淚目', '泪崩', '淚崩'],
    ['泪目', 'tearing up', '思わず涙', '눈물 난다', 'les larmes aux yeux', 'se me saltan las lágrimas', 'me emocionei', 'Tränen in den Augen']],
  [['no cap', 'nocap'],
    ['真没吹牛', 'no cap', 'ガチで', '진짜로', 'sans mentir', 'sin mentir', 'sem caô', 'ohne Witz']],
  [['yyds', '永远的神', '永遠的神', 'goated', 'g.o.a.t.'],
    ['永远的神', 'greatest of all time', '歴代最高', '역대 최고', 'le meilleur de tous les temps', 'el mejor de todos los tiempos', 'o melhor de todos os tempos', 'der Beste aller Zeiten', 'GOAT']],
  [['ggwp', 'gg wp', 'good game well played'],
    ['打得漂亮', 'GGWP', 'ナイスゲーム', '좋은 경기였어요', 'bien joué', 'bien jugado', 'bem jogado', 'gut gespielt']],
  [['ragebait', 'rage bait', 'rage-bait', '引战帖', '引戰帖'],
    ['引战帖', 'rage bait', '炎上狙い', '분노 유발 게시물', 'contenu provocateur', 'contenido para provocar indignación', 'conteúdo para provocar indignação', 'gezielte Empörung']],
  [['doomscroll', 'doomscrolling', 'doom-scrolling'],
    ['狂刷负面新闻', 'doomscrolling', 'ドゥームスクローリング', '둠스크롤링', 'doomscrolling', 'doomscrolling', 'doomscrolling', 'Doomscrolling']],
];

const lookup = new Map(entries.flatMap(([spellings, terms]) => spellings.map(s => [s.toLowerCase(), terms])));

function slangTerms(keyword) {
  const key = keyword.normalize('NFKC').trim().toLowerCase().replace(/^#/, '')
    .replace(/[!?。！？]+$/u, '').trim().replace(/\s+/g, ' ');
  return lookup.get(key);
}

// For longer queries, keep the subject and qualifiers together. Only rewrite
// distinctive expressions; phrases like "no cap on spending" stay intact.
function clarifySlang(keyword) {
  return keyword
    .replace(/笑死我了|笑不活了/g, '让我笑个不停')
    .replace(/社死(?:现场|現場|瞬间|瞬間)/g, '非常尴尬的瞬间')
    .replace(/上班摸[鱼魚]/g, '上班时偷懒')
    .replace(/\b(?:lmao|lmfao|rofl)\b/gi, 'laughing so hard')
    .replace(/\brage[ -]?bait\b/gi, 'content designed to provoke outrage');
}

module.exports = { slangTerms, clarifySlang };
