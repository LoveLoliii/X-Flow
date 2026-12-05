class VideoReelEngine {
  constructor(options) {
    this.onIndexChange = options.onIndexChange || (() => {});
    this.onNearEnd = options.onNearEnd || (() => {});
    this.onDoubleTapLike = options.onDoubleTapLike || (() => {});
    this.onStateChange = options.onStateChange || (() => {});

    this.videos = [];
    this.currentIndex = 0;
    this.isActive = false;
    this.isAnimating = false;
    this.muted = Boolean(options.muted);
    this.volume = typeof options.volume === 'number' ? options.volume : 0.85;
    this.autoNext = Boolean(options.autoNext);

    // Persistent LRU DOM Media Cache (keeps prev/next & upcoming items pre-decoded in memory)
    this.nodeCache = new Map(); // id -> { shell, mediaEl, item, isPhoto }
    this.maxCacheSize = 26;
    this.prefetchRunway = 10;
    this.savedTimes = new Map(); // id -> playback currentTime in seconds

    // DOM elements
    this.stage = document.getElementById('reel-stage');
    this.track = document.getElementById('reel-track');
    this.backdrop = document.getElementById('reel-backdrop');
    this.slotPrev = document.getElementById('slot-prev');
    this.slotCurr = document.getElementById('slot-curr');
    this.slotNext = document.getElementById('slot-next');
    this.centerIndicator = document.getElementById('center-indicator');

    // Offscreen warm pool so ±2/±3 neighbor videos stay buffered & frame-ready
    this.warmPool = document.createElement('div');
    this.warmPool.setAttribute('aria-hidden', 'true');
    this.warmPool.style.cssText =
      'position:absolute;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';
    this.stage.appendChild(this.warmPool);

    this.scrubContainer = document.getElementById('scrub-container');
    this.scrubBar = document.getElementById('scrub-bar');
    this.scrubBuffered = document.getElementById('scrub-buffered');
    this.scrubProgress = document.getElementById('scrub-progress');
    this.scrubThumb = document.getElementById('scrub-thumb');
    this.timeCurrent = document.getElementById('time-current');
    this.timeDuration = document.getElementById('time-duration');

    // Drag gesture state
    this.dragging = false;
    this.pointerId = null;
    this.startY = 0;
    this.currentDy = 0;
    this.lastY = 0;
    this.lastTime = 0;
    this.velocity = 0;

    // Click vs double-click detection
    this.lastTapTime = 0;
    this.singleTapTimer = null;

    // Wheel gesture state
    this.wheelLockUntil = 0;
    this.wheelAccum = 0;
    this.wheelResetTimer = null;

    // Scrubbing & smooth 60fps progress loop state
    this.isScrubbing = false;
    this.scrubPointerId = null;
    this.wasPlayingBeforeScrub = false;
    this.lastScrubTargetSec = 0;
    this.lastLiveSeekAt = 0;
    this.scrubHideTimer = null;
    this.rafId = null;

    this.bindEvents();
  }

  startProgressLoop() {
    if (this.rafId !== null) return;
    const step = () => {
      if (!this.isActive) {
        this.rafId = null;
        return;
      }
      if (!this.isScrubbing) {
        const cur = this.getCurrentVideo();
        const vid = this.slotCurr.querySelector('video');
        if (cur && cur.mediaType !== 'photo' && vid && !vid.paused) {
          this.syncScrubUI(vid, cur);
        }
      }
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  stopProgressLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  revealScrubBar() {
    if (!this.isActive || this.videos.length === 0) return;
    const cur = this.getCurrentVideo();
    if (cur && cur.mediaType === 'photo') return;
    this.stage.classList.add('scrub-visible');
    clearTimeout(this.scrubHideTimer);
    this.scrubHideTimer = setTimeout(() => {
      if (!this.isScrubbing && !this.scrubContainer.matches(':hover')) {
        this.stage.classList.remove('scrub-visible');
      }
    }, 1800);
  }

  bindEvents() {
    this.stage.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    window.addEventListener('pointermove', (e) => this.handlePointerMove(e));
    window.addEventListener('pointerup', (e) => this.handlePointerUp(e));
    window.addEventListener('pointercancel', (e) => this.handlePointerUp(e));

    this.stage.addEventListener('mousemove', () => this.revealScrubBar());
    this.stage.addEventListener('mouseleave', () => {
      clearTimeout(this.scrubHideTimer);
      if (!this.isScrubbing) {
        this.stage.classList.remove('scrub-visible');
      }
    });

    this.stage.addEventListener('wheel', (e) => this.handleWheel(e), { passive: false });

    this.scrubBar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const vid = this.slotCurr.querySelector('video');
      if (!vid) return;

      this.isScrubbing = true;
      this.scrubPointerId = e.pointerId;
      try {
        this.scrubBar.setPointerCapture(e.pointerId);
      } catch {}

      this.wasPlayingBeforeScrub = !vid.paused;
      if (!vid.paused) {
        try { vid.pause(); } catch {}
      }

      this.scrubContainer.classList.add('scrubbing');
      this.revealScrubBar();
      this.seekByPointer(e, true);
    });

    const onScrubMove = (e) => {
      if (!this.isScrubbing) return;
      if (this.scrubPointerId !== null && e.pointerId !== this.scrubPointerId) return;
      this.seekByPointer(e, false);
    };

    const finishScrub = (e) => {
      if (!this.isScrubbing) return;
      if (this.scrubPointerId !== null && e.pointerId !== undefined && e.pointerId !== this.scrubPointerId) return;

      const vid = this.slotCurr.querySelector('video');
      if (vid && Number.isFinite(this.lastScrubTargetSec)) {
        try { vid.currentTime = this.lastScrubTargetSec; } catch {}
      }
      try {
        if (this.scrubPointerId !== null) this.scrubBar.releasePointerCapture(this.scrubPointerId);
      } catch {}

      this.isScrubbing = false;
      this.scrubPointerId = null;
      this.scrubContainer.classList.remove('scrubbing');

      if (this.wasPlayingBeforeScrub && vid && this.isActive) {
        vid.play().catch(() => {});
      }
      this.revealScrubBar();
    };

    window.addEventListener('pointermove', onScrubMove);
    window.addEventListener('pointerup', finishScrub);
    window.addEventListener('pointercancel', finishScrub);
  }

  shouldIgnoreTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    return Boolean(
      target.closest('button') ||
      target.closest('input') ||
      target.closest('.reel-meta') ||
      target.closest('.reel-actions') ||
      target.closest('.scrub-container') ||
      target.closest('.reel-top-hud') ||
      target.closest('.pip-bar') ||
      target.closest('.reel-empty')
    );
  }

  handlePointerDown(e) {
    if (!this.isActive || this.isAnimating || this.videos.length === 0) return;
    if (e.button !== 0) return;
    if (this.shouldIgnoreTarget(e.target)) return;

    this.dragging = true;
    this.pointerId = e.pointerId;
    this.startY = e.clientY;
    this.lastY = e.clientY;
    this.currentDy = 0;
    this.lastTime = performance.now();
    this.velocity = 0;

    this.track.classList.remove('animating');
    this.stage.classList.add('dragging');
  }

  handlePointerMove(e) {
    if (!this.dragging || e.pointerId !== this.pointerId) return;

    const now = performance.now();
    const dt = Math.max(now - this.lastTime, 1);
    const dyRaw = e.clientY - this.startY;
    this.velocity = (e.clientY - this.lastY) / dt;
    this.lastY = e.clientY;
    this.lastTime = now;

    let dy = dyRaw;
    if (dy > 0 && this.currentIndex === 0) {
      dy = dy * 0.26;
    } else if (dy < 0 && this.currentIndex >= this.videos.length - 1) {
      dy = dy * 0.26;
    }

    this.currentDy = dy;
    this.track.style.transform = `translate3d(0, ${dy}px, 0)`;
  }

  handlePointerUp(e) {
    if (!this.dragging || e.pointerId !== this.pointerId) return;
    this.dragging = false;
    this.pointerId = null;
    this.stage.classList.remove('dragging');

    const stageH = this.stage.clientHeight || 700;
    const rawDy = e.clientY - this.startY;

    if (Math.abs(rawDy) < 8) {
      this.track.style.transform = 'translate3d(0, 0, 0)';
      this.handleTap();
      return;
    }

    const threshold = Math.min(stageH * 0.19, 150);
    const isFastUp = this.velocity < -0.42 && rawDy < -24;
    const isFastDown = this.velocity > 0.42 && rawDy > 24;

    if ((rawDy < -threshold || isFastUp) && this.currentIndex < this.videos.length - 1) {
      this.animateToOffset(-1);
    } else if ((rawDy > threshold || isFastDown) && this.currentIndex > 0) {
      this.animateToOffset(1);
    } else {
      this.track.classList.add('animating');
      this.track.style.transform = 'translate3d(0, 0, 0)';
      if (rawDy < -threshold && this.currentIndex >= this.videos.length - 1) {
        this.onNearEnd();
      }
    }
  }

  handleTap() {
    const now = performance.now();
    if (now - this.lastTapTime < 240) {
      clearTimeout(this.singleTapTimer);
      this.lastTapTime = 0;
      this.showCenterFeedback('heart');
      const cur = this.getCurrentVideo();
      if (cur) this.onDoubleTapLike(cur);
    } else {
      this.lastTapTime = now;
      this.singleTapTimer = setTimeout(() => {
        this.togglePlayPause();
      }, 220);
    }
  }

  handleWheel(e) {
    if (!this.isActive || this.videos.length === 0) return;
    if (this.shouldIgnoreTarget(e.target)) return;
    e.preventDefault();

    const now = performance.now();
    if (this.isAnimating || now < this.wheelLockUntil) return;

    this.wheelAccum += e.deltaY;
    clearTimeout(this.wheelResetTimer);
    this.wheelResetTimer = setTimeout(() => {
      this.wheelAccum = 0;
    }, 140);

    if (Math.abs(this.wheelAccum) >= 42) {
      const dir = this.wheelAccum > 0 ? 1 : -1;
      this.wheelAccum = 0;
      this.wheelLockUntil = now + 360;
      if (dir > 0) {
        this.next();
      } else {
        this.prev();
      }
    }
  }

  saveCurrentProgress() {
    const cur = this.getCurrentVideo();
    const vid = this.slotCurr.querySelector('video');
    if (cur && vid && Number.isFinite(vid.currentTime)) {
      if (Number.isFinite(vid.duration) && vid.duration - vid.currentTime < 1.2) {
        this.savedTimes.set(cur.id, 0);
      } else {
        this.savedTimes.set(cur.id, vid.currentTime);
      }
    }
  }

  animateToOffset(slotDirection) {
    if (this.isAnimating) return;
    this.isAnimating = true;

    this.saveCurrentProgress();
    const currentVideoEl = this.slotCurr.querySelector('video');
    if (currentVideoEl) {
      try { currentVideoEl.pause(); } catch {}
    }

    this.track.classList.add('animating');
    this.track.style.transform = `translate3d(0, ${slotDirection * 100}%, 0)`;

    const finish = () => {
      this.track.removeEventListener('transitionend', onEnd);
      clearTimeout(fallbackTimer);
      if (this.pendingTransition !== finish) return;
      this.pendingTransition = null;

      this.currentIndex = Math.max(
        0,
        Math.min(this.videos.length - 1, this.currentIndex - slotDirection)
      );

      this.track.classList.remove('animating');
      this.track.style.transform = 'translate3d(0, 0, 0)';
      this.isAnimating = false;

      this.renderSlots();
      this.onIndexChange(this.currentIndex, this.getCurrentVideo());

      if (this.videos.length - 1 - this.currentIndex <= this.prefetchRunway) {
        this.onNearEnd();
      }
    };

    const onEnd = (ev) => {
      if (ev.target === this.track) finish();
    };
    this.track.addEventListener('transitionend', onEnd);
    const fallbackTimer = setTimeout(finish, 380);
    this.pendingTransition = finish;
  }

  next() {
    if (!this.isActive || this.isAnimating || this.videos.length === 0) return;
    if (this.currentIndex < this.videos.length - 1) {
      this.animateToOffset(-1);
    } else {
      this.onNearEnd();
    }
  }

  prev() {
    if (!this.isActive || this.isAnimating || this.videos.length === 0) return;
    if (this.currentIndex > 0) {
      this.animateToOffset(1);
    }
  }

  /**
   * Seamlessly switch to another channel's cached list & exact index without losing progress.
   */
  switchChannel(list, targetIndex = 0) {
    this.pendingTransition = null;
    this.saveCurrentProgress();
    this.pauseAll();
    this.isAnimating = false;
    this.track.classList.remove('animating');
    this.track.style.transform = 'translate3d(0, 0, 0)';

    this.videos = Array.isArray(list) ? list.slice() : [];
    this.currentIndex = this.videos.length > 0
      ? Math.max(0, Math.min(this.videos.length - 1, targetIndex))
      : 0;

    this.renderSlots();
    this.onIndexChange(this.currentIndex, this.getCurrentVideo());
  }

  /**
   * Append / update current channel's list without interrupting active video playback.
   */
  setVideos(list, jumpToIndex = null) {
    const prevCount = this.videos.length;
    this.videos = Array.isArray(list) ? list.slice() : [];

    if (typeof jumpToIndex === 'number' && jumpToIndex >= 0 && jumpToIndex < this.videos.length) {
      this.saveCurrentProgress();
      this.currentIndex = jumpToIndex;
      this.renderSlots();
      this.onIndexChange(this.currentIndex, this.getCurrentVideo());
      return;
    }

    if (this.currentIndex >= this.videos.length) {
      this.currentIndex = Math.max(0, this.videos.length - 1);
    }

    if (prevCount === 0 && this.videos.length > 0) {
      this.renderSlots();
      this.onIndexChange(this.currentIndex, this.getCurrentVideo());
    } else if (this.videos.length > prevCount) {
      // Populate next slot & pre-warm upcoming neighbors without disturbing slotCurr!
      this.syncNeighborsOnly();
    }
  }

  jumpToTweet(tweetId) {
    const idx = this.videos.findIndex((v) => v.tweetId === tweetId);
    if (idx !== -1) {
      this.saveCurrentProgress();
      this.currentIndex = idx;
      this.renderSlots();
      this.onIndexChange(this.currentIndex, this.getCurrentVideo());
      return true;
    }
    return false;
  }

  setActive(active) {
    const next = Boolean(active);
    if (this.isActive === next) return;
    this.isActive = next;

    if (this.isActive) {
      this.startProgressLoop();
      if (this.videos.length > 0) {
        const currItem = this.getCurrentVideo();
        const existingEntry = currItem ? this.nodeCache.get(currItem.id) : null;
        if (existingEntry && existingEntry.shell.parentNode === this.slotCurr) {
          // Resume in-place without re-mounting
          if (!existingEntry.isPhoto) {
            existingEntry.mediaEl.muted = this.muted;
            existingEntry.mediaEl.volume = this.volume;
            existingEntry.mediaEl.play().catch(() => {});
            this.syncScrubUI(existingEntry.mediaEl, currItem);
          }
          this.onIndexChange(this.currentIndex, currItem);
        } else {
          this.renderSlots();
          this.onIndexChange(this.currentIndex, currItem);
        }
      }
    } else {
      this.stopProgressLoop();
      this.saveCurrentProgress();
      this.pauseAll();
    }
  }

  getCurrentVideo() {
    return this.videos[this.currentIndex] || null;
  }

  pauseAll() {
    for (const entry of this.nodeCache.values()) {
      if (!entry.isPhoto && entry.mediaEl) {
        try { entry.mediaEl.pause(); } catch {}
      }
    }
  }

  togglePlayPause() {
    const vid = this.slotCurr.querySelector('video');
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
      this.showCenterFeedback('play');
    } else {
      vid.pause();
      this.showCenterFeedback('pause');
    }
  }

  resolveDuration(video, item) {
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      return video.duration;
    }
    const cur = item || this.getCurrentVideo();
    if (cur && cur.durationMs > 0) {
      return cur.durationMs / 1000;
    }
    return 0;
  }

  seekRelative(deltaSec) {
    const vid = this.slotCurr.querySelector('video');
    const cur = this.getCurrentVideo();
    const dur = this.resolveDuration(vid, cur);
    if (!vid || dur <= 0) return;
    vid.currentTime = Math.max(0, Math.min(dur, vid.currentTime + deltaSec));
    this.syncScrubUI(vid, cur, true);
    this.revealScrubBar();
  }

  seekByPointer(e, forceCommit = false) {
    const vid = this.slotCurr.querySelector('video');
    const cur = this.getCurrentVideo();
    const dur = this.resolveDuration(vid, cur);
    if (!vid || dur <= 0) return;

    const rect = this.scrubBar.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSec = ratio * dur;
    this.lastScrubTargetSec = targetSec;

    const pct = ratio * 100;
    this.scrubProgress.style.width = `${pct}%`;
    if (this.scrubThumb) this.scrubThumb.style.left = `${pct}%`;
    this.timeCurrent.textContent = formatTime(targetSec);
    this.timeDuration.textContent = formatTime(dur);

    // Throttle actual decoder seek during pointermove so dragging never stutters
    const now = performance.now();
    if (forceCommit || now - this.lastLiveSeekAt >= 55) {
      this.lastLiveSeekAt = now;
      try { vid.currentTime = targetSec; } catch {}
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    const vid = this.slotCurr.querySelector('video');
    if (vid) vid.muted = this.muted;
    this.onStateChange({ muted: this.muted, volume: this.volume, autoNext: this.autoNext });
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol)));
    if (this.volume > 0 && this.muted) this.muted = false;
    const vid = this.slotCurr.querySelector('video');
    if (vid) {
      vid.volume = this.volume;
      vid.muted = this.muted;
    }
    this.onStateChange({ muted: this.muted, volume: this.volume, autoNext: this.autoNext });
  }

  setAutoNext(flag) {
    this.autoNext = Boolean(flag);
    for (const entry of this.nodeCache.values()) {
      if (!entry.isPhoto && entry.mediaEl) {
        entry.mediaEl.loop = !this.autoNext;
      }
    }
    this.onStateChange({ muted: this.muted, volume: this.volume, autoNext: this.autoNext });
  }

  showCenterFeedback(kind) {
    this.centerIndicator.innerHTML = '';
    const el = document.createElement('div');
    if (kind === 'heart') {
      el.className = 'center-heart';
      el.textContent = '♥';
    } else {
      el.className = 'center-glyph';
      el.textContent = kind === 'play' ? '▶' : '❚❚';
    }
    this.centerIndicator.appendChild(el);
    setTimeout(() => {
      if (el.parentNode === this.centerIndicator) {
        this.centerIndicator.removeChild(el);
      }
    }, 640);
  }

  /**
   * Create or retrieve a persistent cached DOM node for an item (LRU refreshed).
   */
  getOrCreateMediaEntry(item, preloadHint = 'auto') {
    if (!item) return null;

    if (this.nodeCache.has(item.id)) {
      const existing = this.nodeCache.get(item.id);
      // Refresh LRU order
      this.nodeCache.delete(item.id);
      this.nodeCache.set(item.id, existing);
      if (!existing.isPhoto && preloadHint === 'auto' && existing.mediaEl.preload !== 'auto') {
        existing.mediaEl.preload = 'auto';
      }
      return existing;
    }

    const shell = document.createElement('div');
    shell.className = 'reel-video-shell';

    const ar = Array.isArray(item.aspectRatio) && item.aspectRatio.length === 2
      ? item.aspectRatio[0] / Math.max(item.aspectRatio[1], 1)
      : 16 / 9;

    const isPhoto = item.mediaType === 'photo';
    let mediaEl;

    if (isPhoto) {
      const img = document.createElement('img');
      img.className = 'reel-photo';
      img.classList.add(ar < 1 ? 'portrait' : 'landscape');
      img.decoding = 'async';
      img.loading = 'eager';
      img.src = item.imageUrl || item.posterUrl || '';
      img.alt = '';
      img.draggable = false;
      shell.appendChild(img);
      mediaEl = img;
    } else {
      const video = document.createElement('video');
      video.className = 'reel-video';
      video.classList.add(ar < 1 ? 'portrait' : 'landscape');
      video.playsInline = true;
      video.preload = preloadHint;
      video.poster = item.posterUrl || '';
      video.loop = !this.autoNext;
      video.muted = true;
      video.volume = this.volume;

      let variantIdx = 0;
      const variants = item.variants && item.variants.length > 0
        ? item.variants.map((v) => v.url)
        : [item.videoUrl];
      video.src = variants[0];

      video.addEventListener('error', () => {
        variantIdx++;
        if (variantIdx < variants.length) {
          video.src = variants[variantIdx];
          if (this.isActive && this.getCurrentVideo()?.id === item.id) {
            video.play().catch(() => {});
          }
        }
      });

      video.addEventListener('timeupdate', () => {
        if (this.getCurrentVideo()?.id !== item.id) return;
        this.syncScrubUI(video, item);
      });

      video.addEventListener('progress', () => {
        if (this.getCurrentVideo()?.id !== item.id) return;
        this.syncBufferedUI(video, item);
      });

      video.addEventListener('loadedmetadata', () => {
        if (this.getCurrentVideo()?.id !== item.id) return;
        this.syncScrubUI(video, item);
        this.syncBufferedUI(video, item);
      });

      video.addEventListener('ended', () => {
        if (this.getCurrentVideo()?.id !== item.id) return;
        this.savedTimes.set(item.id, 0);
        if (this.autoNext && this.isActive) {
          this.next();
        }
      });

      shell.appendChild(video);
      mediaEl = video;
    }

    const entry = { shell, mediaEl, item, isPhoto };
    this.nodeCache.set(item.id, entry);
    this.pruneCache();
    return entry;
  }

  syncScrubUI(video, item, force = false) {
    if (this.isScrubbing && !force) return;
    const dur = this.resolveDuration(video, item);
    if (!video || dur <= 0) {
      this.scrubProgress.style.width = '0%';
      if (this.scrubThumb) this.scrubThumb.style.left = '0%';
      this.timeCurrent.textContent = '0:00';
      this.timeDuration.textContent = '0:00';
      return;
    }
    const curTime = Number.isFinite(video.currentTime) ? Math.min(dur, Math.max(0, video.currentTime)) : 0;
    const pct = (curTime / dur) * 100;
    this.scrubProgress.style.width = `${pct}%`;
    if (this.scrubThumb) this.scrubThumb.style.left = `${pct}%`;
    this.timeCurrent.textContent = formatTime(curTime);
    this.timeDuration.textContent = formatTime(dur);
  }

  syncBufferedUI(video, item) {
    const dur = this.resolveDuration(video, item);
    if (!video || dur <= 0) {
      this.scrubBuffered.style.width = '0%';
      return;
    }
    if (video.buffered.length > 0) {
      const end = video.buffered.end(video.buffered.length - 1);
      this.scrubBuffered.style.width = `${Math.min(100, (end / dur) * 100)}%`;
    } else {
      this.scrubBuffered.style.width = '0%';
    }
  }

  mountIntoSlot(slotEl, entry) {
    // Move any displaced child back to warmPool instead of destroying its buffered decoder!
    while (slotEl.firstChild) {
      const child = slotEl.firstChild;
      if (entry && child === entry.shell) break;
      this.warmPool.appendChild(child);
    }
    if (entry && entry.shell.parentNode !== slotEl) {
      slotEl.appendChild(entry.shell);
    }
  }

  pruneCache() {
    if (this.nodeCache.size <= this.maxCacheSize) return;
    const protectedIds = new Set();
    for (let offset = -2; offset <= 3; offset++) {
      const neighbor = this.videos[this.currentIndex + offset];
      if (neighbor) protectedIds.add(neighbor.id);
    }

    for (const [id, entry] of this.nodeCache.entries()) {
      if (this.nodeCache.size <= this.maxCacheSize) break;
      if (protectedIds.has(id)) continue;
      if (
        entry.shell.parentNode === this.slotPrev ||
        entry.shell.parentNode === this.slotCurr ||
        entry.shell.parentNode === this.slotNext
      ) {
        continue;
      }
      if (!entry.isPhoto && entry.mediaEl) {
        try {
          entry.mediaEl.pause();
          entry.mediaEl.removeAttribute('src');
          entry.mediaEl.load();
        } catch {}
      }
      entry.shell.remove();
      this.nodeCache.delete(id);
    }
  }

  prewarmSurrounding() {
    // Pre-buffer +2, +3 (full auto) and -2, +4, +5 in warmPool so fast scrolling never waits on MP4 buffering
    const offsets = [2, 3, -2, 4, 5];
    for (const offset of offsets) {
      const target = this.videos[this.currentIndex + offset];
      if (!target) continue;
      const preloadMode = offset > 0 && offset <= 3 ? 'auto' : (offset === -2 ? 'auto' : 'metadata');
      const entry = this.getOrCreateMediaEntry(target, preloadMode);
      if (
        entry &&
        entry.shell.parentNode !== this.slotPrev &&
        entry.shell.parentNode !== this.slotCurr &&
        entry.shell.parentNode !== this.slotNext &&
        entry.shell.parentNode !== this.warmPool
      ) {
        this.warmPool.appendChild(entry.shell);
      }
    }
  }

  syncNeighborsOnly() {
    const prevItem = this.videos[this.currentIndex - 1] || null;
    const nextItem = this.videos[this.currentIndex + 1] || null;
    const prevEntry = prevItem ? this.getOrCreateMediaEntry(prevItem, 'auto') : null;
    const nextEntry = nextItem ? this.getOrCreateMediaEntry(nextItem, 'auto') : null;
    this.mountIntoSlot(this.slotPrev, prevEntry);
    this.mountIntoSlot(this.slotNext, nextEntry);
    this.prewarmSurrounding();
  }

  renderSlots() {
    const prevItem = this.videos[this.currentIndex - 1] || null;
    const currItem = this.videos[this.currentIndex] || null;
    const nextItem = this.videos[this.currentIndex + 1] || null;

    const prevEntry = prevItem ? this.getOrCreateMediaEntry(prevItem, 'auto') : null;
    const currEntry = currItem ? this.getOrCreateMediaEntry(currItem, 'auto') : null;
    const nextEntry = nextItem ? this.getOrCreateMediaEntry(nextItem, 'auto') : null;

    // Pause non-current cached videos
    for (const [id, entry] of this.nodeCache.entries()) {
      if (!entry.isPhoto && entry.mediaEl && id !== currItem?.id) {
        try {
          entry.mediaEl.pause();
          entry.mediaEl.muted = true;
        } catch {}
      }
    }

    this.mountIntoSlot(this.slotPrev, prevEntry);
    this.mountIntoSlot(this.slotCurr, currEntry);
    this.mountIntoSlot(this.slotNext, nextEntry);

    if (currEntry && !currEntry.isPhoto) {
      const video = currEntry.mediaEl;
      video.loop = !this.autoNext;
      video.volume = this.volume;
      video.muted = this.muted;

      // Restore saved timestamp if user previously watched part of this video
      const savedTime = this.savedTimes.get(currItem.id);
      if (typeof savedTime === 'number' && savedTime > 0.3) {
        if (video.readyState >= 1) {
          try { video.currentTime = savedTime; } catch {}
        } else {
          video.addEventListener(
            'loadedmetadata',
            () => {
              try { video.currentTime = savedTime; } catch {}
            },
            { once: true }
          );
        }
      }

      this.syncScrubUI(video, currItem, true);
      this.syncBufferedUI(video, currItem);

      if (this.isActive) {
        video.play().catch(() => {
          video.muted = true;
          video.play().catch(() => {});
        });
      }
    }

    const bgUrl = currItem?.posterUrl || currItem?.imageUrl || '';
    this.backdrop.style.backgroundImage = bgUrl ? `url("${bgUrl}")` : 'none';
    this.stage.classList.toggle('is-photo', Boolean(currItem && currItem.mediaType === 'photo'));

    this.prewarmSurrounding();
  }
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

window.VideoReelEngine = VideoReelEngine;
