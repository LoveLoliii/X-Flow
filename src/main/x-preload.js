const { ipcRenderer, webFrame } = require('electron');

// Pure JavaScript function serialized via .toString() — zero template-literal escaping bugs!
function mainWorldBootstrap() {
  if (window.__X_FLOW_INSTALLED__) return;
  window.__X_FLOW_INSTALLED__ = true;
  window.__xFlowSeenIds = window.__xFlowSeenIds || [];

  // Listen for seenTweetIds updates from preload isolated world
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || !ev.data.__xFlowInternal) return;
    if (ev.data.type === 'SET_SEEN_IDS' && Array.isArray(ev.data.ids)) {
      const merged = new Set(window.__xFlowSeenIds);
      ev.data.ids.forEach((id) => {
        if (/^\d+$/.test(String(id))) merged.add(String(id));
      });
      window.__xFlowSeenIds = Array.from(merged).slice(-80);
    }
  });

  function mergeSeenTweetIdsIntoBody(rawBody) {
    if (typeof rawBody !== 'string' || !window.__xFlowSeenIds || window.__xFlowSeenIds.length === 0) {
      return rawBody;
    }
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && parsed.variables && typeof parsed.variables === 'object') {
        const existing = Array.isArray(parsed.variables.seenTweetIds)
          ? parsed.variables.seenTweetIds.map(String)
          : [];
        const merged = Array.from(new Set([...existing, ...window.__xFlowSeenIds])).slice(-80);
        parsed.variables.seenTweetIds = merged;
        return JSON.stringify(parsed);
      }
    } catch {}
    return rawBody;
  }

  function isHomeTimelineUrl(url) {
    return typeof url === 'string' && /\/(HomeTimeline|HomeLatestTimeline)(\?|$)/i.test(url);
  }

  // Inject real seenTweetIds into X's outgoing HomeTimeline GraphQL requests so X's server
  // marks watched posts as seen across sessions just like native web scrolling!
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xFlowMethod = method;
    this.__xFlowReqUrl = typeof url === 'string' ? url : '';
    return origXhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body, ...rest) {
    if (
      String(this.__xFlowMethod || '').toUpperCase() === 'POST' &&
      isHomeTimelineUrl(this.__xFlowReqUrl) &&
      typeof body === 'string'
    ) {
      body = mergeSeenTweetIdsIntoBody(body);
    }
    return origXhrSend.call(this, body, ...rest);
  };

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    try {
      const reqUrl = typeof input === 'string' ? input : (input && input.url) || '';
      if (init && String(init.method || '').toUpperCase() === 'POST' && isHomeTimelineUrl(reqUrl) && typeof init.body === 'string') {
        init = Object.assign({}, init, { body: mergeSeenTweetIdsIntoBody(init.body) });
      }
    } catch {}
    return origFetch.call(this, input, init);
  };

  function injectStyle() {
    if (document.getElementById('x-flow-injected-style')) return;
    const style = document.createElement('style');
    style.id = 'x-flow-injected-style';
    style.textContent = [
      '.x-flow-swipe-launch {',
      '  position: absolute; top: 10px; right: 10px; z-index: 9999;',
      '  display: inline-flex; align-items: center; gap: 5px;',
      '  padding: 5px 11px; border-radius: 999px;',
      '  border: 1px solid rgba(255, 255, 255, 0.24);',
      '  background: rgba(15, 20, 25, 0.78); backdrop-filter: blur(10px);',
      '  color: #ffffff; font-size: 12px; font-weight: 600; cursor: pointer;',
      '  opacity: 0; transform: translateY(-2px);',
      '  transition: opacity 0.18s ease, transform 0.18s ease, background 0.18s ease;',
      '  pointer-events: auto;',
      '}',
      '[data-testid="videoComponent"]:hover .x-flow-swipe-launch,',
      '[data-testid="videoPlayer"]:hover .x-flow-swipe-launch,',
      '.x-flow-swipe-launch:hover { opacity: 1; transform: translateY(0); }',
      '.x-flow-swipe-launch:hover { background: #1d9bf0; border-color: #1d9bf0; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function findTweetIdFromElement(el) {
    const article = el.closest('article[data-testid="tweet"]');
    if (!article) return null;
    const links = article.querySelectorAll('a[href*="/status/"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/\/status\/(\d+)/);
      if (match) return match[1];
    }
    return null;
  }

  function decorateVideoPlayers() {
    injectStyle();
    const players = document.querySelectorAll(
      '[data-testid="videoComponent"], [data-testid="videoPlayer"]'
    );
    players.forEach((player) => {
      if (player.querySelector('.x-flow-swipe-launch')) return;
      const tweetId = findTweetIdFromElement(player);
      if (!tweetId) return;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'x-flow-swipe-launch';
      btn.textContent = '▶ 沉浸刷';
      btn.title = '像手机一样上下滑动刷视频';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.postMessage({ __xFlow: true, type: 'OPEN_VIDEO', tweetId }, '*');
      });
      if (getComputedStyle(player).position === 'static') {
        player.style.position = 'relative';
      }
      player.appendChild(btn);
    });
  }

  let lastReportedScreenName = '';
  function getScreenNameFromDom() {
    const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = profileLink ? profileLink.getAttribute('href') || '' : '';
    const m1 = href.match(/^\/([A-Za-z0-9_]{1,30})\/?$/);
    if (m1 && m1[1]) return m1[1];

    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    const txt = switcher ? switcher.textContent || '' : '';
    const m2 = txt.match(/@([A-Za-z0-9_]{1,30})/);
    if (m2 && m2[1]) return m2[1];

    const pathMatch = (window.location.pathname || '').match(/^\/([A-Za-z0-9_]{1,30})\/likes\/?$/i);
    if (pathMatch && pathMatch[1] && pathMatch[1].toLowerCase() !== 'i') {
      return pathMatch[1];
    }
    return '';
  }

  function detectProfileHandle() {
    const handle = getScreenNameFromDom();
    if (handle && handle !== lastReportedScreenName) {
      lastReportedScreenName = handle;
      window.postMessage({ __xFlow: true, type: 'PROFILE_DETECTED', screenName: handle }, '*');
    }
  }

  // DOM fallback scanner for /likes pages (captures rendered photos in case of cached DOM)
  const domSeenIds = new Set();
  function scanDomMediaOnLikesPage() {
    if (!/\/likes\/?$/i.test(window.location.pathname || '')) return;
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    const found = [];

    articles.forEach((art) => {
      const statusLink = art.querySelector('a[href*="/status/"]');
      const href = statusLink ? statusLink.getAttribute('href') || '' : '';
      const idMatch = href.match(/\/([A-Za-z0-9_]+)\/status\/(\d+)/);
      if (!idMatch) return;
      const screenName = idMatch[1];
      const tweetId = idMatch[2];

      const imgs = Array.from(art.querySelectorAll('img[src*="pbs.twimg.com/media/"]'));
      if (imgs.length === 0) return;

      const avatarImg = art.querySelector('[data-testid="Tweet-User-Avatar"] img');
      const userNameBlock = art.querySelector('[data-testid="User-Name"]');
      const nameSpan = userNameBlock ? userNameBlock.querySelector('span') : null;
      const displayName = (nameSpan && nameSpan.textContent ? nameSpan.textContent.trim() : '') || screenName;
      const textEl = art.querySelector('[data-testid="tweetText"]');
      const text = textEl && textEl.textContent ? textEl.textContent.trim() : '';

      const total = imgs.length;
      imgs.forEach((img, idx) => {
        const itemKey = tweetId + '_' + idx;
        if (domSeenIds.has(itemKey)) return;
        domSeenIds.add(itemKey);

        const rawSrc = img.getAttribute('src') || '';
        const baseSrc = rawSrc.split('?')[0];
        const highRes = baseSrc ? baseSrc + '?name=large' : rawSrc;
        const w = img.naturalWidth || 16;
        const h = img.naturalHeight || 9;

        found.push({
          id: itemKey,
          tweetId,
          videoUrl: '',
          imageUrl: highRes,
          variants: [],
          posterUrl: highRes,
          durationMs: 0,
          aspectRatio: [w, h],
          mediaType: 'photo',
          mediaIndex: idx + 1,
          mediaTotal: total,
          text,
          createdAt: '',
          author: {
            name: displayName,
            screenName,
            avatarUrl: avatarImg ? avatarImg.getAttribute('src') || '' : '',
            verified: Boolean(art.querySelector('[data-testid="icon-verified"]')),
          },
          metrics: { likes: 0, retweets: 0, replies: 0, bookmarks: 0, views: 0 },
          viewerState: { liked: true, retweeted: false, bookmarked: false },
          tweetUrl: 'https://x.com/' + screenName + '/status/' + tweetId,
          source: '喜欢',
        });
      });
    });

    if (found.length > 0) {
      window.postMessage({ __xFlow: true, type: 'VIDEOS_FOUND', videos: found, source: '喜欢' }, '*');
    }
  }

  let decorateTimer = null;
  const observer = new MutationObserver(() => {
    if (decorateTimer) return;
    decorateTimer = setTimeout(() => {
      decorateTimer = null;
      decorateVideoPlayers();
      detectProfileHandle();
      scanDomMediaOnLikesPage();
    }, 350);
  });

  function startObserver() {
    if (!document.body) {
      setTimeout(startObserver, 200);
      return;
    }
    decorateVideoPlayers();
    detectProfileHandle();
    scanDomMediaOnLikesPage();
    observer.observe(document.body, { childList: true, subtree: true });
  }
  startObserver();
}

function installMainWorldHook() {
  const script = '(' + mainWorldBootstrap.toString() + ')();';
  webFrame.executeJavaScript(script).then(() => {
    ipcRenderer.invoke('watched:get-recent').then((ids) => {
      if (Array.isArray(ids) && ids.length > 0) {
        window.postMessage({ __xFlowInternal: true, type: 'SET_SEEN_IDS', ids }, '*');
      }
    }).catch(() => {});
  }).catch((err) => {
    console.error('[x-preload] bootstrap failed:', err);
  });
}

installMainWorldHook();
window.addEventListener('DOMContentLoaded', installMainWorldHook);

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || !event.data.__xFlow) return;
  if (event.data.type === 'VIDEOS_FOUND') {
    ipcRenderer.sendToHost('x-videos', {
      videos: event.data.videos,
      source: event.data.source,
    });
  } else if (event.data.type === 'OPEN_VIDEO') {
    ipcRenderer.sendToHost('x-open-video', {
      tweetId: event.data.tweetId,
    });
  } else if (event.data.type === 'PROFILE_DETECTED') {
    ipcRenderer.sendToHost('x-profile', {
      screenName: event.data.screenName,
    });
  }
});

let loadingMoreUntil = 0;
let reelModeActive = false;

ipcRenderer.on('x-command', (_event, cmd) => {
  if (!cmd || !cmd.type) return;

  if (cmd.type === 'LOAD_MORE') {
    const steps = cmd.steps || 3;
    loadingMoreUntil = Date.now() + steps * 480 + 900;
    let count = 0;
    const tick = () => {
      // Jump straight to actual bottom of X timeline so X's pagination sentinel fires immediately!
      const docEl = document.documentElement;
      const targetTop = Math.max(
        window.scrollY + Math.max(window.innerHeight * 1.5, 1000),
        (docEl ? docEl.scrollHeight : 0) - window.innerHeight + 200
      );
      window.scrollTo({ top: targetTop, behavior: 'instant' });
      count++;
      if (count < steps) {
        setTimeout(tick, 420);
      }
    };
    tick();
  }

  if (cmd.type === 'PAUSE_ALL_VIDEOS') {
    reelModeActive = Boolean(cmd.reelActive ?? true);
    document.querySelectorAll('video').forEach((v) => {
      try {
        v.pause();
      } catch {}
    });
  }

  if (cmd.type === 'SYNC_IMPRESSION' && cmd.tweetId) {
    const tid = String(cmd.tweetId);
    window.postMessage({ __xFlowInternal: true, type: 'SET_SEEN_IDS', ids: [tid] }, '*');

    // Advance viewport forward (never backward!) so X's native IntersectionObserver fires
    // without pulling scrollY away from the bottom pagination sentinel!
    if (Date.now() > loadingMoreUntil) {
      const articles = document.querySelectorAll('article[data-testid="tweet"]');
      for (const art of articles) {
        if (art.querySelector(`a[href*="/status/${tid}"]`)) {
          const rect = art.getBoundingClientRect();
          if (rect.top > window.innerHeight * 0.45) {
            window.scrollBy({ top: rect.top - window.innerHeight * 0.35, behavior: 'instant' });
          }
          if (reelModeActive) {
            const silenceInline = () => {
              document.querySelectorAll('video').forEach((v) => {
                try { v.pause(); v.muted = true; } catch {}
              });
            };
            silenceInline();
            setTimeout(silenceInline, 180);
            setTimeout(silenceInline, 500);
          }
          break;
        }
      }
    }
  }

  if (cmd.type === 'OPEN_LIKES') {
    let attempts = 0;
    const tryNavigate = () => {
      const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
      const href = profileLink ? profileLink.getAttribute('href') || '' : '';
      const m1 = href.match(/^\/([A-Za-z0-9_]{1,30})\/?$/);
      let screenName = m1 && m1[1] ? m1[1] : '';
      if (!screenName) {
        const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
        const m2 = (switcher ? switcher.textContent || '' : '').match(/@([A-Za-z0-9_]{1,30})/);
        if (m2 && m2[1]) screenName = m2[1];
      }

      if (screenName) {
        ipcRenderer.sendToHost('x-profile', { screenName });
        const targetPath = `/${screenName}/likes`;
        if ((window.location.pathname || '').toLowerCase() !== targetPath.toLowerCase()) {
          window.location.href = `https://x.com${targetPath}`;
        }
      } else if (attempts < 24) {
        attempts++;
        setTimeout(tryNavigate, 250);
      } else {
        ipcRenderer.sendToHost('x-likes-need-login', {});
      }
    };
    tryNavigate();
  }
});
