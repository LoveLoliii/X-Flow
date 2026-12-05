function inferSource(url, pageUrl = '') {
  if (/Likes/i.test(url || '') || /\/likes(\/|\?|$)/i.test(pageUrl || '')) return '喜欢';
  if (!url) return '推荐';
  if (/HomeLatestTimeline/i.test(url)) return '关注';
  if (/HomeTimeline/i.test(url)) return '推荐';
  if (/Bookmarks/i.test(url)) return '书签';
  if (/SearchTimeline|Adaptive/i.test(url)) return '搜索';
  if (/UserMedia|UserTweets/i.test(url)) return '主页';
  if (/Explore|GenericTimeline/i.test(url)) return '探索';
  if (/TweetDetail/i.test(url)) return '详情';
  return 'X 视频';
}

function unwrapTweet(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.__typename === 'TweetWithVisibilityResults' && node.tweet) {
    return node.tweet;
  }
  if (node.__typename === 'Tweet' || (node.rest_id && node.legacy)) {
    return node;
  }
  return null;
}

function extractAuthor(tweet) {
  const userResult =
    tweet?.core?.user_results?.result ||
    tweet?.core?.user_result?.result ||
    null;
  const legacy = userResult?.legacy || {};
  const core = userResult?.core || {};
  const avatar = userResult?.avatar?.image_url || legacy.profile_image_url_https || '';
  const screenName = core.screen_name || legacy.screen_name || 'unknown';
  const name = core.name || legacy.name || screenName;
  const verified = Boolean(
    userResult?.is_blue_verified || legacy.verified || userResult?.verification?.verified
  );
  return {
    name,
    screenName,
    avatarUrl: avatar.replace('_normal', '_bigger'),
    verified,
  };
}

function pickBestMp4(variants) {
  if (!Array.isArray(variants)) return null;
  const mp4s = variants
    .filter((v) => v && v.content_type === 'video/mp4' && v.url)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  if (mp4s.length > 0) {
    const sweetSpot = mp4s.find((v) => (v.bitrate || 0) <= 2500000);
    return {
      best: (sweetSpot || mp4s[0]).url,
      variants: mp4s.map((v) => ({ url: v.url, bitrate: v.bitrate || 0 })),
    };
  }
  return null;
}

function cleanText(raw) {
  if (!raw) return '';
  return raw.replace(/\s*https:\/\/t\.co\/[A-Za-z0-9]+\s*$/g, '').trim();
}

function extractMediaFromTweet(rawTweet, source, includePhotos, outList, seenKeys) {
  const tweet = unwrapTweet(rawTweet);
  if (!tweet || !tweet.legacy) return;

  const rtResult = tweet.legacy?.retweeted_status_result?.result;
  if (rtResult) {
    extractMediaFromTweet(rtResult, source, includePhotos, outList, seenKeys);
    return;
  }

  const legacy = tweet.legacy;
  const tweetId = String(tweet.rest_id || legacy.id_str || '');
  if (!tweetId) return;

  const mediaList =
    legacy.extended_entities?.media ||
    legacy.entities?.media ||
    [];

  if (!Array.isArray(mediaList) || mediaList.length === 0) return;

  const author = extractAuthor(tweet);
  const noteText = tweet.note_tweet?.note_tweet_results?.result?.text;
  const text = cleanText(noteText || legacy.full_text || '');
  const viewsCount = Number(tweet.views?.count || 0) || 0;

  const validMedia = [];
  mediaList.forEach((media) => {
    if (!media) return;
    if (media.type === 'video' || media.type === 'animated_gif') {
      const picked = pickBestMp4(media.video_info?.variants);
      if (picked && picked.best) {
        validMedia.push({ kind: media.type, media, picked });
      }
    } else if (includePhotos && media.type === 'photo' && media.media_url_https) {
      validMedia.push({ kind: 'photo', media, picked: null });
    }
  });

  if (validMedia.length === 0) return;

  const total = validMedia.length;
  validMedia.forEach((entry, idx) => {
    const { kind, media, picked } = entry;
    const key = tweetId + '_' + idx;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const isPhoto = kind === 'photo';
    const origW = media.original_info?.width || 16;
    const origH = media.original_info?.height || 9;
    const highResPhoto = isPhoto
      ? (media.media_url_https.includes('?')
          ? media.media_url_https
          : media.media_url_https + '?name=large')
      : '';

    outList.push({
      id: key,
      tweetId,
      mediaId: media.id_str || media.media_key || '',
      videoUrl: isPhoto ? '' : picked.best,
      imageUrl: highResPhoto,
      variants: isPhoto ? [] : picked.variants,
      posterUrl: media.media_url_https || '',
      durationMs: isPhoto ? 0 : (media.video_info?.duration_millis || 0),
      aspectRatio: isPhoto ? [origW, origH] : (media.video_info?.aspect_ratio || [16, 9]),
      mediaType: kind,
      mediaIndex: idx + 1,
      mediaTotal: total,
      text,
      createdAt: legacy.created_at || '',
      author,
      metrics: {
        likes: legacy.favorite_count || 0,
        retweets: (legacy.retweet_count || 0) + (legacy.quote_count || 0),
        replies: legacy.reply_count || 0,
        bookmarks: legacy.bookmark_count || 0,
        views: viewsCount,
      },
      viewerState: {
        liked: source === '喜欢' ? true : Boolean(legacy.favorited),
        retweeted: Boolean(legacy.retweeted),
        bookmarked: Boolean(legacy.bookmarked),
      },
      tweetUrl: 'https://x.com/' + author.screenName + '/status/' + tweetId,
      source,
    });
  });
}

function isInterestingApiUrl(url) {
  if (typeof url !== 'string') return false;
  return (
    url.includes('/i/api/graphql/') ||
    url.includes('/i/api/2/') ||
    url.includes('/account/settings.json') ||
    url.includes('Likes') ||
    url.includes('Timeline') ||
    url.includes('Bookmarks') ||
    url.includes('TweetDetail') ||
    url.includes('UserMedia') ||
    url.includes('Search')
  );
}

function extractMediaFromGraphqlJson(root, reqUrl, pageUrl = '') {
  const source = inferSource(reqUrl, pageUrl);
  // Always extract photos too (tagged with mediaType: 'photo'), so renderer can show them in 💗 喜欢
  const includePhotos = true;
  const out = [];
  const seenKeys = new Set();
  const stack = [root];
  let visited = 0;

  while (stack.length > 0 && visited < 50000) {
    const cur = stack.pop();
    visited++;
    if (!cur || typeof cur !== 'object') continue;

    if (
      cur.__typename === 'Tweet' ||
      cur.__typename === 'TweetWithVisibilityResults' ||
      (cur.rest_id && cur.legacy && (cur.legacy.extended_entities || cur.legacy.entities))
    ) {
      extractMediaFromTweet(cur, source, includePhotos, out, seenKeys);
    }

    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) {
        if (cur[i] && typeof cur[i] === 'object') stack.push(cur[i]);
      }
    } else {
      const keys = Object.keys(cur);
      for (let i = keys.length - 1; i >= 0; i--) {
        const val = cur[keys[i]];
        if (val && typeof val === 'object') stack.push(val);
      }
    }
  }

  return { videos: out, source };
}

function searchPageExhausted(json, requestedCursor) {
  const instructions = json?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions;
  if (json?.errors?.length || !Array.isArray(instructions)) return undefined;
  if (!instructions.length) return true;
  const bottomEnded = instructions.some(i => i.type === 'TimelineTerminateTimeline' &&
    ['bottom', 'both'].includes(String(i.direction).toLowerCase()));
  if (bottomEnded) return true;
  const pages = instructions.filter(i => i.type === 'TimelineAddEntries' && Array.isArray(i.entries));
  if (!pages.length) return undefined;
  const entries = pages.flatMap(i => i.entries);
  for (const i of instructions) {
    if (i.type === 'TimelineReplaceEntry' && i.entry) entries.push(i.entry);
  }
  const bottom = entries.find(e => e.content?.cursorType === 'Bottom' || e.entryId?.startsWith('cursor-bottom-'));
  if (entries.every(e => e.content?.cursorType || e.entryId?.startsWith('cursor-'))) return true;
  return !bottom?.content?.value || bottom.content.value === requestedCursor;
}

module.exports = {
  searchPageExhausted,
  isInterestingApiUrl,
  extractMediaFromGraphqlJson,
};
