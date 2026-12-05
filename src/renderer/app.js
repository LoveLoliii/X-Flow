(async function initApp() {
  const api = window.xFlowAPI;
  const config = await api.getConfig();
  let settings = config.settings;

  const versionEl = document.getElementById('app-version');
  if (versionEl) versionEl.textContent = config.version ? `v${config.version}` : '';
  const btnCheckUpdate = document.getElementById('btn-check-update');
  btnCheckUpdate?.addEventListener('click', () => api.checkForUpdates?.());

  // Downloaded updates wait for an explicit click; quitting the app is not an install.
  const btnInstallUpdate = document.getElementById('btn-install-update');
  btnInstallUpdate?.addEventListener('click', () => {
    if (btnInstallUpdate.disabled) return;
    btnInstallUpdate.disabled = true;
    showToast('正在安装更新，应用会重新启动');
    setTimeout(async () => {
      const installed = await api.installUpdate?.();
      if (!installed) btnInstallUpdate.disabled = false;
    }, 600);
  });
  api.onUpdateReady?.(({ version } = {}) => {
    if (!btnInstallUpdate) return;
    btnInstallUpdate.classList.remove('hidden');
    if (version) btnInstallUpdate.title = `新版本 v${version} 已下载，点击安装并重启`;
  });

  // Order matches the checkbox list in the filter sheet.
  const DEFAULT_TRANSLATE_LANGS = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es', 'pt', 'de'];

  let hotFilters = {
    translateKeyword: true,
    translateLangs: DEFAULT_TRANSLATE_LANGS,
    keyword: '', nativeVideo: true, minLikes: '10', until: '2026-12-01', since: '2026-11-01',
    ...settings.hotFilters,
  };

  function hotQuery(filters) {
    return window.XFlowQuery.hotQuery(filters);
  }

  function buildHotVideosUrl(useLive = false) {
    const params = new URLSearchParams({ q: hotQuery(hotFilters), src: 'typed_query', f: useLive ? 'live' : 'top' });
    return `https://x.com/search?${params}`;
  }

  let hotLiveMode = false;
  let exhaustedHotQuery = null;
  const maxEmptyHotPeriods = 3;
  let emptyHotPeriods = Number.isInteger(settings.emptyHotPeriods) ? settings.emptyHotPeriods : 0;
  // Whole calendar months follow the calendar. Other custom ranges keep their day count.
  function periodFor({ since, until }) {
    if (!since || !until || since >= until) return null;
    const start = new Date(since), end = new Date(until);
    if (start.getUTCDate() === 1 && end.getUTCDate() === 1) {
      return { months: (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth() };
    }
    return { days: (end - start) / 86400000 };
  }
  let hotPeriod = settings.hotPeriod ?? periodFor(hotFilters);

  function tryPreviousHotPeriod() {
    if (activeSource !== 'hot-videos' || currentMode !== 'reel' || webviewChannel !== activeSource ||
        filterDialog.open || !hotPeriod || exhaustedHotQuery !== hotQuery(hotFilters) ||
        channelStore['hot-videos'].items.length || emptyHotPeriods >= maxEmptyHotPeriods) return false;
    const until = hotFilters.since;
    // No earlier X posts exist before the service launched.
    if (until <= '2006-03-21') return false;
    emptyHotPeriods++;
    if (emptyHotPeriods === maxEmptyHotPeriods) {
      api.saveSettings({ emptyHotPeriods });
      reelLoadingPill.classList.add('hidden');
      updateCountsUI();
      return true;
    }
    const start = new Date(until);
    if (hotPeriod.months) start.setUTCMonth(start.getUTCMonth() - hotPeriod.months);
    else start.setUTCDate(start.getUTCDate() - hotPeriod.days);
    const since = start.toISOString().slice(0, 10);
    hotFilters = { ...hotFilters, since, until };
    exhaustedHotQuery = null;
    hotLiveMode = false;
    consecutiveFilteredBatches = 0;
    api.saveSettings({ hotFilters, hotPeriod, emptyHotPeriods });
    navigateWebviewToChannel('hot-videos');
    updateCountsUI();
    showToast(`当前时段无匹配视频，已搜索 ${since} 至 ${until}（不含）`);
    return true;
  }
  const SOURCE_URLS = {
    home: 'https://x.com/home',
    'hot-videos': buildHotVideosUrl(false),
    bookmarks: 'https://x.com/i/bookmarks',
    explore: 'https://x.com/explore',
  };

  // Persistent Watched History & Cross-Discovery Deduplication
  // (Applied to 推荐/热门/探索 so watched or cross-tab duplicate videos never reappear;
  //  喜欢 & 书签 are personal collections and always show all items.)
  const DISCOVERY_CHANNELS = new Set(['home', 'hot-videos', 'explore']);
  const watchedKeys = new Set(Array.isArray(config.watchedIds) ? config.watchedIds.map(String) : []);
  const discoverySeenItems = new Set(); // id (tweetId_mediaIdx) already queued across discovery tabs
  let watchDwellTimer = null;
  let consecutiveFilteredBatches = 0;

  function wasWatched(item, source = 'home') {
    // Older histories only identify the post. New records identify each video.
    if (watchedKeys.has(String(item.tweetId))) return true;
    if (source === 'home' && item.mediaId) return watchedKeys.has('media:' + item.mediaId);
    return watchedKeys.has('post:' + item.tweetId);
  }

  function markItemWatched(item) {
    if (!item || !item.tweetId) return;
    const tid = String(item.tweetId);
    // Sync native X web viewport impression + HomeTimeline seenTweetIds
    sendToX({ type: 'SYNC_IMPRESSION', tweetId: tid });
    const keys = [item.mediaId ? 'post:' + tid : tid];
    if (item.mediaId) keys.push('media:' + item.mediaId);
    const fresh = keys.filter(key => !watchedKeys.has(key));
    if (fresh.length) {
      fresh.forEach(key => watchedKeys.add(key));
      api.recordWatched?.(fresh);
    }
  }

  function scheduleWatchRecord(item) {
    clearTimeout(watchDwellTimer);
    if (!item || currentMode !== 'reel') return;
    if (activeSource === 'home') {
      markItemWatched(item);
      return;
    }
    watchDwellTimer = setTimeout(() => {
      if (currentMode === 'reel' && reel.getCurrentVideo()?.id === item.id) {
        markItemWatched(item);
      }
    }, 850);
  }

  const CHANNELS = ['home', 'hot-videos', 'likes', 'bookmarks', 'explore'];
  const channelStore = {};
  for (const key of CHANNELS) {
    channelStore[key] = {
      items: [],
      idSet: new Set(),
      currentIndex: 0,
      initialized: key === 'home',
    };
  }

  // App state
  let currentMode = 'browse'; // 'browse' | 'reel'
  let activeSource = 'home';
  let webviewChannel = 'home'; // Which channel xWebview is currently pointed at
  let isFetchingMore = false;
  let lastFetchTime = 0;
  let homeRefreshTime = 0;
  let drawerOpen = false;
  let isAlwaysOnTop = false;
  let isPipMode = false;
  let myScreenName = settings.myScreenName || '';

  function getActiveBucket() {
    return channelStore[activeSource];
  }

  // DOM refs
  const btnModeBrowse = document.getElementById('btn-mode-browse');
  const btnModeReel = document.getElementById('btn-mode-reel');
  const videoCountBadge = document.getElementById('video-count-badge');
  const sourceChips = document.querySelectorAll('.source-chip');

  const btnBack = document.getElementById('btn-back');
  const btnReload = document.getElementById('btn-reload');
  const btnPip = document.getElementById('btn-pip');
  const btnPin = document.getElementById('btn-pin');
  const btnHelp = document.getElementById('btn-help');
  const btnProxy = document.getElementById('btn-proxy');
  const proxyStatusDot = document.getElementById('proxy-status-dot');
  const shortcutsPopover = document.getElementById('shortcuts-popover');
  const pipTitle = document.getElementById('pip-title');
  const btnExitPip = document.getElementById('btn-exit-pip');
  const btnPipClose = document.getElementById('btn-pip-close');
  const actPip = document.getElementById('act-pip');

  const browseView = document.getElementById('browse-view');
  const reelView = document.getElementById('reel-view');
  const floatingCta = document.getElementById('floating-reel-cta');
  const floatingCount = document.getElementById('floating-reel-count');

  const reelEmpty = document.getElementById('reel-empty');
  const emptyTitle = document.getElementById('empty-title');
  const emptyDesc = document.getElementById('empty-desc');
  const reelMeta = document.getElementById('reel-meta');
  const reelActions = document.getElementById('reel-actions');
  const scrubContainer = document.getElementById('scrub-container');
  const reelIndexPill = document.getElementById('reel-index-pill');
  const reelLoadingPill = document.getElementById('reel-loading-pill');
  const btnFetchMore = document.getElementById('btn-fetch-more');
  const filterButton = document.getElementById('hot-filter-button');
  const filterDialog = document.getElementById('hot-filter-dialog');
  const filterForm = document.getElementById('hot-filter-form');
  const fields = filterForm.elements;
  const langGroup = document.getElementById('translate-lang-group');
  const langBoxes = Array.from(filterForm.elements.translateLang || []);

  function savedTranslateLangs() {
    return Array.isArray(hotFilters.translateLangs) ? hotFilters.translateLangs : DEFAULT_TRANSLATE_LANGS;
  }

  function sameLangSet(a = [], b = []) {
    const left = [...a].sort();
    const right = [...b].sort();
    return left.length === right.length && left.every((lang, i) => lang === right[i]);
  }

  filterButton.addEventListener('click', () => {
    for (const name of ['keyword', 'minLikes', 'since', 'until']) fields[name].value = hotFilters[name];
    fields.nativeVideo.checked = hotFilters.nativeVideo;
    fields.translateKeyword.checked = hotFilters.translateKeyword !== false;
    const saved = savedTranslateLangs();
    for (const box of langBoxes) box.checked = saved.includes(box.value);
    langGroup.classList.toggle('hidden', !fields.translateKeyword.checked);
    filterDialog.showModal();
  });
  document.getElementById('cancel-hot-filter').onclick = () => filterDialog.close();
  filterForm.oninput = () => {
    fields.until.setCustomValidity('');
    fields.keyword.setCustomValidity('');
    langGroup.classList.toggle('hidden', !fields.translateKeyword.checked);
  };
  let filterRevision = 0;
  filterForm.onsubmit = async (event) => {
    event.preventDefault();
    const next = {
      translateKeyword: fields.translateKeyword.checked,
      translateLangs: langBoxes.filter(box => box.checked).map(box => box.value),
      keyword: fields.keyword.value.trim(), nativeVideo: fields.nativeVideo.checked,
      minLikes: fields.minLikes.value === '' ? '' : String(fields.minLikes.valueAsNumber),
      since: fields.since.value, until: fields.until.value,
    };
    if (next.since && next.until && next.since >= next.until) {
      fields.until.setCustomValidity('截止日期须晚于开始日期。');
    }
    if (!hotQuery(next)) fields.keyword.setCustomValidity('请输入关键字或选择至少一项筛选条件。');
    if (!filterForm.reportValidity()) return;
    filterDialog.close();
    const revision = ++filterRevision;

    // A keyword is searched in several languages at once so posts written in
    // English / Japanese / Korean / French / Spanish / Portuguese / German
    // still match it.
    if (next.translateKeyword && next.keyword) {
      showToast('正在翻译关键字…');
      try {
        next.keywordAliases = await api.expandKeyword(next.keyword, next.translateLangs) || [];
      } catch {
        next.keywordAliases = [];
      }
      if (!next.keywordAliases.length && next.keyword === hotFilters.keyword && hotFilters.translateKeyword
          && sameLangSet(next.translateLangs, savedTranslateLangs())) {
        next.keywordAliases = hotFilters.keywordAliases || [];
      }
    } else {
      next.keywordAliases = [];
    }

    if (revision !== filterRevision) return;
    if (hotQuery(next) === hotQuery(hotFilters)) {
      if (next.translateKeyword !== hotFilters.translateKeyword
          || !sameLangSet(next.translateLangs, savedTranslateLangs())) {
        hotFilters = next;
        api.saveSettings({ hotFilters });
      }
      return;
    }
    hotFilters = next;
    hotPeriod = periodFor(next);
    exhaustedHotQuery = null;
    emptyHotPeriods = 0;
    api.saveSettings({ hotFilters, hotPeriod, emptyHotPeriods });
    const bucket = channelStore['hot-videos'];
    for (const id of bucket.idSet) discoverySeenItems.delete(id);
    bucket.idSet.clear();
    bucket.items = [];
    bucket.currentIndex = 0;
    hotLiveMode = false;
    consecutiveFilteredBatches = 0;
    if (activeSource !== 'hot-videos') {
      bucket.initialized = false;
      return;
    }
    if (drawerOpen) toggleDrawer(false);
    reel.switchChannel(bucket.items);
    updateCountsUI();
    navigateWebviewToChannel('hot-videos');
    const aliasCount = next.keywordAliases.length;
    showToast(aliasCount ? `已应用热门筛选（关键字含 ${aliasCount} 种译文）` : '已应用热门筛选');
  };

  const metaAvatar = document.getElementById('meta-avatar');
  const metaName = document.getElementById('meta-name');
  const metaVerified = document.getElementById('meta-verified');
  const metaSource = document.getElementById('meta-source');
  const metaHandle = document.getElementById('meta-handle');
  const metaText = document.getElementById('meta-text');

  const actLike = document.getElementById('act-like');
  const actReply = document.getElementById('act-reply');
  const actRetweet = document.getElementById('act-retweet');
  const actBookmark = document.getElementById('act-bookmark');
  const actMute = document.getElementById('act-mute');
  const iconVolOn = document.getElementById('icon-vol-on');
  const iconVolOff = document.getElementById('icon-vol-off');
  const volumeSlider = document.getElementById('volume-slider');
  const actAutoNext = document.getElementById('act-autonext');
  const actOpenX = document.getElementById('act-open-x');

  const countLike = document.getElementById('count-like');
  const countReply = document.getElementById('count-reply');
  const countRetweet = document.getElementById('count-retweet');
  const countBookmark = document.getElementById('count-bookmark');

  const commentDrawer = document.getElementById('comment-drawer');
  const drawerHost = document.getElementById('drawer-webview-host');
  let drawerWebview = null;

  const toastEl = document.getElementById('toast');
  let toastTimer = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 2400);
  }

  function formatCount(n) {
    const num = Number(n) || 0;
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(num);
  }

  // ==================== Mount Real X.com WebView ====================
  const xHost = document.getElementById('x-webview-host');
  const xWebview = document.createElement('webview');
  xWebview.id = 'x-webview';
  xWebview.setAttribute('partition', config.partition);
  xWebview.setAttribute('preload', config.xPreloadUrl);
  xWebview.setAttribute('allowpopups', '');
  xWebview.src = SOURCE_URLS.home;
  xHost.appendChild(xWebview);

  function sendToX(cmd) {
    try {
      xWebview.send('x-command', cmd);
    } catch {}
  }

  function navigateWebviewToChannel(sourceKey) {
    webviewChannel = sourceKey;
    channelStore[sourceKey].initialized = true;
    if (sourceKey === 'likes') {
      if (myScreenName) {
        xWebview.loadURL(`https://x.com/${myScreenName}/likes`);
      } else {
        sendToX({ type: 'OPEN_LIKES' });
      }
    } else if (sourceKey === 'hot-videos') {
      SOURCE_URLS['hot-videos'] = buildHotVideosUrl(hotLiveMode);
      xWebview.loadURL(SOURCE_URLS['hot-videos']);
    } else if (SOURCE_URLS[sourceKey]) {
      xWebview.loadURL(SOURCE_URLS[sourceKey]);
    }
  }

  // ==================== Video Reel Engine ====================
  const reel = new window.VideoReelEngine({
    muted: settings.muted,
    volume: settings.volume,
    autoNext: settings.autoNext,
    onIndexChange: (index, item) => {
      getActiveBucket().currentIndex = index;
      scheduleWatchRecord(item);
      updateReelHud(index, item);
      if (drawerOpen && item) {
        loadDrawerUrl(item.tweetUrl);
      }
    },
    onNearEnd: () => {
      requestMoreVideos();
    },
    onDoubleTapLike: (item) => {
      if (!item.viewerState.liked) {
        triggerVideoAction('like');
      }
    },
    onStateChange: (st) => {
      syncPlaybackControls(st);
      api.saveSettings({ muted: st.muted, volume: st.volume, autoNext: st.autoNext });
    },
  });

  function syncPlaybackControls(st) {
    iconVolOn.classList.toggle('hidden', st.muted || st.volume === 0);
    iconVolOff.classList.toggle('hidden', !(st.muted || st.volume === 0));
    volumeSlider.value = String(st.muted ? 0 : st.volume);
    actAutoNext.classList.toggle('active', st.autoNext);
    actAutoNext.title = st.autoNext ? '当前：自动连播下一条（点击切换循环）' : '当前：单条循环（点击开启自动连播）';
  }
  syncPlaybackControls({ muted: settings.muted, volume: settings.volume, autoNext: settings.autoNext });

  function updateCountsUI() {
    filterButton.hidden = activeSource !== 'hot-videos';
    const refreshLabel = activeSource === 'home' ? '重新获取推荐视频' : '加载更多内容';
    btnFetchMore.title = refreshLabel;
    btnFetchMore.setAttribute('aria-label', refreshLabel);
    const bucket = getActiveBucket();
    const count = bucket.items.length;
    videoCountBadge.textContent = String(count);
    floatingCount.textContent = String(count);
    floatingCta.classList.toggle('hidden', count === 0 || currentMode === 'reel');

    const hasVideos = count > 0;
    reelEmpty.classList.toggle('hidden', hasVideos);
    reelMeta.classList.toggle('hidden', !hasVideos);
    reelActions.classList.toggle('hidden', !hasVideos);
    scrubContainer.classList.toggle('hidden', !hasVideos);

    if (!hasVideos && emptyTitle && emptyDesc) {
      if (activeSource === 'likes') {
        emptyTitle.textContent = '正在同步喜欢列表';
        emptyDesc.textContent = '正在从你的 X 喜欢页提取视频与高清图片，完成后即可上下滑动浏览。';
      } else if (activeSource === 'hot-videos') {
        emptyTitle.textContent = emptyHotPeriods >= maxEmptyHotPeriods
          ? '连续 3 个时段没有匹配视频，已停止自动回退' : '暂无符合条件的视频';
        emptyDesc.textContent = hotPeriod
          ? `搜索时段：${hotFilters.since} 至 ${hotFilters.until}（不含截止日）。可点开「筛选」调整条件。`
          : '可以重新同步，或点开「筛选」调整关键字、点赞数和日期范围。';
      } else if (myScreenName) {
        emptyTitle.textContent = '正在同步当前频道';
        emptyDesc.textContent = '已登录 @' + myScreenName + '，正在提取媒体内容，也可手动请求更多。';
      } else {
        emptyTitle.textContent = '准备进入沉浸媒体流';
        emptyDesc.textContent = '在「浏览」中登录账号后，X Flow 会自动提取推荐、喜欢与书签中的视频和图片。';
      }
    }
  }

  function updateReelHud(index, item) {
    const totalCount = getActiveBucket().items.length;
    if (!item) {
      reelIndexPill.textContent = '0 / 0';
      if (pipTitle) pipTitle.textContent = '画中画 · 滚轮切换';
      return;
    }
    reelIndexPill.textContent = `${index + 1} / ${totalCount}`;
    if (pipTitle) pipTitle.textContent = `画中画 · ${index + 1}/${totalCount}`;

    metaAvatar.src = item.author.avatarUrl || '';
    metaName.textContent = item.author.name || 'X User';
    metaVerified.classList.toggle('hidden', !item.author.verified);

    let sourceLabel = item.source || '推荐';
    if (item.mediaTotal && item.mediaTotal > 1) {
      const kindLabel = item.mediaType === 'photo' ? '图' : '视频';
      sourceLabel += ` · ${kindLabel} ${item.mediaIndex}/${item.mediaTotal}`;
    } else if (item.mediaType === 'photo') {
      sourceLabel += ' · 图片';
    }
    metaSource.textContent = sourceLabel;

    metaHandle.textContent = '@' + (item.author.screenName || 'x');
    metaText.textContent = item.text || '';
    metaText.classList.remove('expanded');

    countLike.textContent = formatCount(item.metrics.likes);
    countReply.textContent = formatCount(item.metrics.replies);
    countRetweet.textContent = formatCount(item.metrics.retweets);
    countBookmark.textContent = formatCount(item.metrics.bookmarks);

    actLike.classList.toggle('liked', Boolean(item.viewerState.liked));
    actRetweet.classList.toggle('retweeted', Boolean(item.viewerState.retweeted));
    actBookmark.classList.toggle('bookmarked', Boolean(item.viewerState.bookmarked));
  }

  /**
   * Route extracted items into their matching channel bucket so switching tabs never drops
   * or cross-contaminates cached feeds.
   */
  function resolveTargetChannelForItem(v) {
    if (v.source === '喜欢') return 'likes';
    if (v.source === '书签') return 'bookmarks';
    if (v.source === '探索') return 'explore';
    if (v.source === '推荐' || v.source === '关注') return 'home';
    if (v.source === '搜索') {
      return webviewChannel === 'hot-videos' ? 'hot-videos' : (activeSource === 'likes' ? 'home' : activeSource);
    }
    // Profile / detail / other video pages visited in Browse mode route into current non-likes channel
    return activeSource === 'likes' ? 'home' : activeSource;
  }

  const PREFETCH_RUNWAY = 10; // Start silent background prefetch when <= 10 items remain ahead

  function ensureBufferRunway() {
    const bucket = getActiveBucket();
    const remaining = bucket.items.length - 1 - reel.currentIndex;
    if (remaining <= PREFETCH_RUNWAY) {
      requestMoreVideos(false, remaining > 2);
    }
  }

  function appendVideos(incoming, searchQuery, documentStartedAt = 0) {
    if (!Array.isArray(incoming) || incoming.length === 0) return;
    let addedToActive = 0;
    let skippedWatchedForActive = 0;

    for (const v of incoming) {
      if (!v || !v.id) continue;
      const targetKey = resolveTargetChannelForItem(v);
      if (targetKey === 'home' && documentStartedAt < homeRefreshTime) continue;
      if (targetKey === 'hot-videos' && (v.source !== '搜索' || searchQuery !== hotQuery(hotFilters))) continue;
      const bucket = channelStore[targetKey];
      if (!bucket) continue;

      if (targetKey === 'likes') {
        if (v.mediaType === 'photo' ? !v.imageUrl : !v.videoUrl) continue;
      } else {
        if (v.mediaType === 'photo' || !v.videoUrl) continue;
      }

      const mediaKey = targetKey === 'home' && v.mediaId ? 'media:' + v.mediaId : null;
      if (bucket.idSet.has(v.id) || (mediaKey && bucket.idSet.has(mediaKey))) continue;

      // Deduplicate discovery feeds against watched history & other discovery tabs
      if (DISCOVERY_CHANNELS.has(targetKey)) {
        if (wasWatched(v, targetKey) || discoverySeenItems.has(v.id)) {
          if (targetKey === activeSource) skippedWatchedForActive++;
          continue;
        }
        discoverySeenItems.add(v.id);
      }

      bucket.idSet.add(v.id);
      if (mediaKey) bucket.idSet.add(mediaKey);
      bucket.items.push(v);
      if (targetKey === 'hot-videos' && emptyHotPeriods > 0) {
        emptyHotPeriods = 0;
        exhaustedHotQuery = null;
        api.saveSettings({ emptyHotPeriods });
      }

      if (targetKey === activeSource) {
        addedToActive++;
      }
    }

    if (addedToActive > 0) {
      consecutiveFilteredBatches = 0;
      const activeBucket = getActiveBucket();
      isFetchingMore = false;
      reelLoadingPill.classList.add('hidden');
      updateCountsUI();
      reel.setVideos(activeBucket.items);
      if (currentMode === 'reel') {
        reelIndexPill.textContent = `${reel.currentIndex + 1} / ${activeBucket.items.length}`;
      }
      // Keep topping up silently in the background until we have a 10+ item runway ahead!
      const remaining = activeBucket.items.length - 1 - reel.currentIndex;
      if (remaining < PREFETCH_RUNWAY) {
        setTimeout(() => ensureBufferRunway(), 950);
      }
    } else if (skippedWatchedForActive > 0 && DISCOVERY_CHANNELS.has(activeSource)) {
      consecutiveFilteredBatches++;
      if (activeSource === 'hot-videos' && !hotPeriod && consecutiveFilteredBatches >= 2 && !hotLiveMode) {
        hotLiveMode = true;
        navigateWebviewToChannel('hot-videos');
        setTimeout(() => sendToX({ type: 'LOAD_MORE', steps: 4 }), 1800);
      } else if (consecutiveFilteredBatches <= 8) {
        sendToX({ type: 'LOAD_MORE', steps: 4 });
      }
    }
  }

  function requestMoreVideos(force = false, silent = false) {
    if (tryPreviousHotPeriod()) return;
    if (activeSource === 'hot-videos' && emptyHotPeriods >= maxEmptyHotPeriods) return;
    const now = Date.now();
    if (!force && (isFetchingMore || now - lastFetchTime < 1500)) return;
    isFetchingMore = true;
    lastFetchTime = now;

    // Only show "正在同步" pill if buffer is critically low (<= 2) or user clicked manual refresh
    const remaining = getActiveBucket().items.length - 1 - reel.currentIndex;
    if (!silent && (force || remaining <= 2)) {
      reelLoadingPill.classList.remove('hidden');
    }

    if (webviewChannel !== activeSource) {
      navigateWebviewToChannel(activeSource);
      setTimeout(() => {
        sendToX({ type: 'LOAD_MORE', steps: 4 });
      }, 1900);
    } else {
      sendToX({ type: 'LOAD_MORE', steps: 4 });
    }

    setTimeout(() => {
      isFetchingMore = false;
      reelLoadingPill.classList.add('hidden');
    }, 3800);
  }

  function refreshHomeReel() {
    homeRefreshTime = Date.now();
    const bucket = channelStore.home;
    for (const item of bucket.items) discoverySeenItems.delete(item.id);
    bucket.items = [];
    bucket.idSet.clear();
    bucket.currentIndex = 0;
    consecutiveFilteredBatches = 0;
    isFetchingMore = false;
    lastFetchTime = homeRefreshTime;
    if (drawerOpen) toggleDrawer(false);
    reel.switchChannel(bucket.items);
    updateCountsUI();
    reelLoadingPill.classList.remove('hidden');
    webviewChannel = 'home';
    if (xWebview.getURL() === SOURCE_URLS.home) xWebview.reload();
    else navigateWebviewToChannel('home');
  }

  function refreshReel() {
    if (activeSource === 'home') refreshHomeReel();
    else if (activeSource === 'hot-videos' && emptyHotPeriods >= maxEmptyHotPeriods) {
      // A manual retry searches the selected period again.
      navigateWebviewToChannel('hot-videos');
    } else requestMoreVideos(true);
  }

  function reloadPage() {
    if (currentMode === 'reel' && activeSource === 'home') refreshHomeReel();
    else xWebview.reload();
  }

  // Periodic background runway watchdog while watching in reel mode
  setInterval(() => {
    if (currentMode === 'reel' && !isFetchingMore) {
      ensureBufferRunway();
    }
  }, 3500);

  const pendingActions = new Set();
  let actionQueue = Promise.resolve();
  const actionFields = {
    like: ['liked', 'likes', '点赞'],
    bookmark: ['bookmarked', 'bookmarks', '书签'],
    retweet: ['retweeted', 'retweets', '转发'],
  };

  async function triggerVideoAction(action) {
    const item = reel.getCurrentVideo();
    if (!item) return;
    const key = item.tweetId + ':' + action;
    if (pendingActions.has(key)) return;
    const [flag, metric, label] = actionFields[action];
    const desired = !item.viewerState[flag];
    pendingActions.add(key);
    try {
      const operation = actionQueue.then(() => performTweetAction(xWebview, config.partition, item.tweetId, action, desired,
        () => showToast('正在打开原帖，同步' + label + '状态…')));
      actionQueue = operation.catch(() => {});
      const result = await operation;
      if (result !== 'done') {
        showToast(result === 'missing' ? '原帖互动按钮不可用，请检查登录状态或原帖是否可见' : '未能确认' + label + '状态，请稍后重试');
        return;
      }

      const count = Math.max(0, Number(item.metrics[metric] || 0) + (desired ? 1 : -1));
      for (const bucket of Object.values(channelStore)) {
        for (const copy of bucket.items) {
          if (copy.tweetId !== item.tweetId) continue;
          copy.viewerState[flag] = desired;
          copy.metrics[metric] = count;
        }
      }
      item.viewerState[flag] = desired;
      item.metrics[metric] = count;
      const collection = action === 'like' ? 'likes' : action === 'bookmark' ? 'bookmarks' : null;
      if (collection) {
        const bucket = channelStore[collection];
        const previousItem = bucket.items[bucket.currentIndex];
        if (desired && !bucket.idSet.has(item.id) && (collection === 'likes' || item.mediaType !== 'photo')) {
          bucket.items.unshift({ ...item, source: collection === 'likes' ? '喜欢' : '书签', viewerState: { ...item.viewerState } });
          bucket.idSet.add(item.id);
        } else if (!desired) {
          bucket.items = bucket.items.filter(copy => {
            if (copy.tweetId !== item.tweetId) return true;
            bucket.idSet.delete(copy.id);
            return false;
          });
        }
        const retained = bucket.items.indexOf(previousItem);
        bucket.currentIndex = retained >= 0 ? retained : Math.max(0, Math.min(bucket.currentIndex, bucket.items.length - 1));
        if (activeSource === collection && !desired) {
          reel.switchChannel(bucket.items, bucket.currentIndex);
          updateCountsUI();
        }
      }
      updateReelHud(reel.currentIndex, reel.getCurrentVideo());
    } catch {
      showToast('无法确认' + label + '状态，请检查网络后重试');
    } finally {
      pendingActions.delete(key);
    }
  }

  // ==================== Listen to Main-Process Network Sniffer & X WebView IPC ====================
  api.onMediaBatch((payload) => {
    if (payload?.videos) {
      appendVideos(payload.videos, payload.searchQuery, payload.documentStartedAt);
      if (payload.source === '搜索' && webviewChannel === 'hot-videos' &&
          payload.searchQuery === hotQuery(hotFilters) && payload.searchExhausted === true &&
          (!payload.searchProduct || payload.searchProduct === (hotLiveMode ? 'Latest' : 'Top'))) {
        exhaustedHotQuery = payload.searchQuery;
        tryPreviousHotPeriod();
      }
    }
  });

  api.onProfileDetected((payload) => {
    if (payload?.screenName) {
      myScreenName = payload.screenName;
      updateCountsUI();
    }
  });

  xWebview.addEventListener('ipc-message', (event) => {
    const { channel, args } = event;
    const payload = args?.[0];
    if (channel === 'x-videos' && payload?.videos) {
      appendVideos(payload.videos);
    } else if (channel === 'x-open-video' && payload?.tweetId) {
      switchMode('reel');
      // Search active bucket first, then all buckets
      if (!reel.jumpToTweet(payload.tweetId)) {
        for (const key of CHANNELS) {
          const idx = channelStore[key].items.findIndex((v) => v.tweetId === payload.tweetId);
          if (idx !== -1) {
            channelStore[key].currentIndex = idx;
            switchSource(key);
            break;
          }
        }
      }
    } else if (channel === 'x-profile' && payload?.screenName) {
      myScreenName = payload.screenName;
      api.saveSettings({ myScreenName });
      updateCountsUI();
    } else if (channel === 'x-likes-need-login') {
      showToast('未能识别登录账号，请确认已在「浏览」页登录');
      switchMode('browse');
    }
  });

  // ==================== Mode & Source Switching (With Full Per-Tab Resume!) ====================
  function switchMode(mode) {
    if (currentMode === mode) return;
    const isReel = mode === 'reel';
    currentMode = mode;
    const count = getActiveBucket().items.length;
    document.body.classList.toggle('mode-reel', isReel);
    btnModeBrowse.classList.toggle('active', !isReel);
    btnModeBrowse.setAttribute('aria-selected', String(!isReel));
    btnModeReel.classList.toggle('active', isReel);
    btnModeReel.setAttribute('aria-selected', String(isReel));
    reelView.classList.toggle('active', isReel);
    floatingCta.classList.toggle('hidden', isReel || count === 0);

    if (isReel) {
      sendToX({ type: 'PAUSE_ALL_VIDEOS', reelActive: true });
      reel.setActive(true);
      if (count === 0) {
        requestMoreVideos(true);
      } else {
        ensureBufferRunway();
      }
    } else {
      clearTimeout(watchDwellTimer);
      sendToX({ type: 'PAUSE_ALL_VIDEOS', reelActive: false });
      reel.setActive(false);
    }
  }

  function switchSource(sourceKey) {
    if (!channelStore[sourceKey]) return;

    // Reselecting the active reel tab uses its manual refresh action.
    if (sourceKey === activeSource) {
      if (currentMode !== 'reel' && sourceKey === 'likes') {
        switchMode('reel');
      } else if (currentMode === 'reel') {
        refreshReel();
      } else if (webviewChannel !== sourceKey) {
        navigateWebviewToChannel(sourceKey);
      }
      return;
    }

    // 1. Save current tab's exact position before switching away
    getActiveBucket().currentIndex = reel.currentIndex;

    // 2. Activate target tab & restore its cached list + exact index immediately
    activeSource = sourceKey;
    sourceChips.forEach((chip) => {
      const isMatch = chip.dataset.source === sourceKey;
      chip.classList.toggle('active', isMatch);
      chip.setAttribute('aria-selected', String(isMatch));
    });

    const targetBucket = getActiveBucket();
    updateCountsUI();
    reel.switchChannel(targetBucket.items, targetBucket.currentIndex);
    if (sourceKey === 'likes' && currentMode !== 'reel') switchMode('reel');

    // 3. Only load/scroll background webview if this tab hasn't loaded yet, is near end, or user is in Browse mode
    const remaining = targetBucket.items.length - 1 - targetBucket.currentIndex;
    if (!targetBucket.initialized || targetBucket.items.length === 0) {
      reelLoadingPill.classList.remove('hidden');
      navigateWebviewToChannel(sourceKey);
      setTimeout(() => requestMoreVideos(true), 2500);
    } else if (currentMode === 'browse' && webviewChannel !== sourceKey) {
      navigateWebviewToChannel(sourceKey);
    } else if (remaining <= PREFETCH_RUNWAY) {
      requestMoreVideos(true, remaining > 2);
    } else {
      reelLoadingPill.classList.add('hidden');
    }
  }

  // ==================== Comments Drawer ====================
  function loadDrawerUrl(url) {
    if (!url) return;
    if (!drawerWebview) {
      drawerWebview = document.createElement('webview');
      drawerWebview.setAttribute('partition', config.partition);
      drawerWebview.src = url;
      drawerHost.appendChild(drawerWebview);
    } else if (drawerWebview.src !== url) {
      drawerWebview.loadURL(url);
    }
  }

  function toggleDrawer(force) {
    const next = typeof force === 'boolean' ? force : !drawerOpen;
    drawerOpen = next;
    commentDrawer.classList.toggle('open', drawerOpen);
    if (drawerOpen) {
      const cur = reel.getCurrentVideo();
      if (cur) loadDrawerUrl(cur.tweetUrl);
    }
  }

  // ==================== Bind UI Controls ====================
  async function togglePip(force) {
    const next = typeof force === 'boolean' ? force : !isPipMode;
    if (next) {
      if (drawerOpen) toggleDrawer(false);
      if (currentMode !== 'reel') switchMode('reel');
    }
    isPipMode = await api.setPip(next);
    document.body.classList.toggle('pip-mode', isPipMode);
    btnPip?.classList.toggle('active', isPipMode);
    actPip?.classList.toggle('active', isPipMode);
    if (isPipMode) {
      showToast('已进入画中画 · 滚轮切换上下条 · 按 P 还原');
    }
  }

  btnModeBrowse.addEventListener('click', () => switchMode('browse'));
  btnModeReel.addEventListener('click', () => switchMode('reel'));
  floatingCta.addEventListener('click', () => switchMode('reel'));

  sourceChips.forEach((chip) => {
    chip.addEventListener('click', () => switchSource(chip.dataset.source));
  });

  btnBack.addEventListener('click', () => {
    if (xWebview.canGoBack()) xWebview.goBack();
  });
  btnReload.addEventListener('click', reloadPage);
  btnPip?.addEventListener('click', () => togglePip());
  actPip?.addEventListener('click', () => togglePip());
  btnExitPip?.addEventListener('click', () => togglePip(false));
  btnPipClose?.addEventListener('click', () => api.close());
  btnPin.addEventListener('click', async () => {
    isAlwaysOnTop = await api.setAlwaysOnTop(!isAlwaysOnTop);
    btnPin.classList.toggle('active', isAlwaysOnTop);
    showToast(isAlwaysOnTop ? '已开启窗口置顶' : '已取消窗口置顶');
  });

  // Window buttons
  document.getElementById('win-min').addEventListener('click', () => api.minimize());
  document.getElementById('win-max').addEventListener('click', () => api.toggleMaximize());
  document.getElementById('win-close').addEventListener('click', () => api.close());

  // Reel controls
  document.getElementById('btn-prev-video').addEventListener('click', () => reel.prev());
  document.getElementById('btn-next-video').addEventListener('click', () => reel.next());
  btnFetchMore.addEventListener('click', refreshReel);

  document.getElementById('btn-empty-load').addEventListener('click', refreshReel);
  document.getElementById('btn-empty-browse').addEventListener('click', () => switchMode('browse'));

  metaText.addEventListener('click', () => {
    metaText.classList.toggle('expanded');
  });

  actLike.addEventListener('click', () => triggerVideoAction('like'));
  actRetweet.addEventListener('click', () => triggerVideoAction('retweet'));
  actBookmark.addEventListener('click', () => triggerVideoAction('bookmark'));
  actReply.addEventListener('click', () => toggleDrawer());
  document.getElementById('btn-close-drawer').addEventListener('click', () => toggleDrawer(false));

  actMute.addEventListener('click', () => reel.setMuted(!reel.muted));
  volumeSlider.addEventListener('input', (e) => reel.setVolume(parseFloat(e.target.value)));

  // Keep volume popover open smoothly when moving left or dragging, plus wheel volume control
  const volumeWrap = document.querySelector('.volume-wrap');
  let volumeHideTimer = null;
  let isDraggingVolume = false;
  if (volumeWrap) {
    volumeWrap.addEventListener('mouseenter', () => {
      clearTimeout(volumeHideTimer);
      volumeWrap.classList.add('open');
    });
    volumeWrap.addEventListener('mouseleave', () => {
      if (isDraggingVolume) return;
      clearTimeout(volumeHideTimer);
      volumeHideTimer = setTimeout(() => {
        volumeWrap.classList.remove('open');
      }, 320);
    });
    volumeSlider.addEventListener('pointerdown', () => {
      isDraggingVolume = true;
      clearTimeout(volumeHideTimer);
      volumeWrap.classList.add('open');
    });
    window.addEventListener('pointerup', () => {
      if (!isDraggingVolume) return;
      isDraggingVolume = false;
      if (!volumeWrap.matches(':hover')) {
        volumeHideTimer = setTimeout(() => volumeWrap.classList.remove('open'), 280);
      }
    });
    volumeWrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const step = e.deltaY < 0 ? 0.06 : -0.06;
      const base = reel.muted ? 0 : reel.volume;
      reel.setVolume(Math.max(0, Math.min(1, base + step)));
    }, { passive: false });
  }

  actAutoNext.addEventListener('click', () => {
    reel.setAutoNext(!reel.autoNext);
    showToast(reel.autoNext ? '已开启自动连播下一条' : '已切换为单条循环');
  });
  actOpenX.addEventListener('click', () => {
    const cur = reel.getCurrentVideo();
    if (cur) {
      xWebview.loadURL(cur.tweetUrl);
      switchMode('browse');
    }
  });

  // ==================== Global Keyboard Shortcuts & Popover / Sheet Dismissal ====================
  function toggleShortcutsPopover(force) {
    if (!shortcutsPopover) return;
    const isHidden = shortcutsPopover.classList.contains('hidden');
    const shouldShow = typeof force === 'boolean' ? force : isHidden;
    shortcutsPopover.classList.toggle('hidden', !shouldShow);
    btnHelp?.classList.toggle('active', shouldShow);
  }

  btnHelp?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleShortcutsPopover();
  });

  window.addEventListener('pointerdown', (e) => {
    if (
      shortcutsPopover &&
      !shortcutsPopover.classList.contains('hidden') &&
      !shortcutsPopover.contains(e.target) &&
      e.target !== btnHelp &&
      !btnHelp?.contains(e.target)
    ) {
      toggleShortcutsPopover(false);
    }
  });

  api.onMenuCommand?.((cmd) => {
    if (filterDialog.open && cmd !== 'watched-cleared') return;
    if (cmd === 'open-settings') openProxyModal();
    else if (cmd === 'toggle-mode') switchMode(currentMode === 'reel' ? 'browse' : 'reel');
    else if (cmd === 'toggle-pip') togglePip();
    else if (cmd === 'reload-x') reloadPage();
    else if (cmd === 'watched-cleared') {
      watchedKeys.clear();
      discoverySeenItems.clear();
      showToast('已清除已看视频去重记录');
    }
  });

  window.addEventListener('keydown', (e) => {
    if (filterDialog.open) return;
    if (currentMode === 'reel' && activeSource === 'hot-videos' && e.key.toLowerCase() === 'f'
        && !e.ctrlKey && !e.altKey && !e.metaKey && !isPipMode && proxyModal.classList.contains('hidden')
        && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      filterButton.click();
      return;
    }
    if (e.key === 'Escape' && !proxyModal.classList.contains('hidden')) {
      proxyModal.classList.add('hidden');
      return;
    }
    if (e.key === 'Escape' && shortcutsPopover && !shortcutsPopover.classList.contains('hidden')) {
      toggleShortcutsPopover(false);
      return;
    }

    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

    if (e.key === '?') {
      e.preventDefault();
      toggleShortcutsPopover();
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      if (isPipMode) {
        togglePip(false);
      } else {
        switchMode(currentMode === 'reel' ? 'browse' : 'reel');
      }
      return;
    }

    if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      togglePip();
      return;
    }

    if (currentMode !== 'reel') return;

    if (e.key === 'Escape') {
      if (isPipMode) {
        togglePip(false);
      } else if (drawerOpen) {
        toggleDrawer(false);
      } else {
        switchMode('browse');
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
      case 'j':
      case 'J':
      case 's':
      case 'S':
        e.preventDefault();
        reel.next();
        break;
      case 'ArrowUp':
      case 'k':
      case 'K':
      case 'w':
      case 'W':
        e.preventDefault();
        reel.prev();
        break;
      case ' ':
        e.preventDefault();
        reel.togglePlayPause();
        break;
      case 'ArrowRight':
        e.preventDefault();
        reel.seekRelative(5);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        reel.seekRelative(-5);
        break;
      case 'm':
      case 'M':
        reel.setMuted(!reel.muted);
        break;
      case 'l':
      case 'L':
        triggerVideoAction('like');
        break;
      case 'b':
      case 'B':
        triggerVideoAction('bookmark');
        break;
      case 'c':
      case 'C':
        toggleDrawer();
        break;
    }
  });

  // ==================== Proxy Modal ====================
  const proxyModal = document.getElementById('proxy-modal');
  const proxyUrlInput = document.getElementById('proxy-url-input');
  const proxyRadios = document.querySelectorAll('input[name="proxyMode"]');

  function syncProxyIndicator() {
    proxyStatusDot?.classList.toggle('visible', settings.proxyMode === 'custom');
  }
  syncProxyIndicator();

  function openProxyModal() {
    toggleShortcutsPopover(false);
    proxyRadios.forEach((r) => {
      r.checked = r.value === settings.proxyMode;
    });
    proxyUrlInput.value = settings.proxyUrl || 'http://127.0.0.1:7890';
    proxyUrlInput.disabled = settings.proxyMode !== 'custom';
    proxyModal.classList.remove('hidden');
  }

  proxyRadios.forEach((r) => {
    r.addEventListener('change', () => {
      proxyUrlInput.disabled = r.value !== 'custom';
      if (r.value === 'custom') proxyUrlInput.focus();
    });
  });

  btnProxy.addEventListener('click', openProxyModal);
  proxyModal.addEventListener('pointerdown', (e) => {
    if (e.target === proxyModal) proxyModal.classList.add('hidden');
  });
  document.getElementById('btn-close-proxy').addEventListener('click', () => proxyModal.classList.add('hidden'));
  document.getElementById('btn-cancel-proxy').addEventListener('click', () => proxyModal.classList.add('hidden'));
  document.getElementById('btn-save-proxy').addEventListener('click', async () => {
    const checked = document.querySelector('input[name="proxyMode"]:checked');
    const mode = checked ? checked.value : 'system';
    const url = proxyUrlInput.value.trim();
    settings = await api.saveSettings({ proxyMode: mode, proxyUrl: url });
    syncProxyIndicator();
    proxyModal.classList.add('hidden');
    xWebview.reload();
    showToast('网络代理更改已保存');
  });

  api.onUpdateMessage?.((msg) => {
    if (msg) showToast(msg);
  });

  updateCountsUI();
})();
