// Serialized into the X page. Keep all DOM and timing helpers inside this function.
async function setTweetButton(tweetId, action, desired, detail) {
  if (!/(^|\.)(x\.com|twitter\.com)$/.test(location.hostname)) return 'missing';
  const controls = {
    like: ['like', 'unlike', 'FavoriteTweet', 'UnfavoriteTweet'],
    bookmark: ['bookmark', 'removeBookmark', 'CreateBookmark', 'DeleteBookmark'],
    retweet: ['retweet', 'unretweet', 'CreateRetweet', 'DeleteRetweet'],
  };
  const [off, on, add, remove] = controls[action];
  const pause = () => new Promise(resolve => setTimeout(resolve, 100));
  async function waitFor(read, milliseconds) {
    const end = Date.now() + milliseconds;
    do {
      const value = read();
      if (value) return value;
      if (Date.now() >= end) return null;
      await pause();
    } while (true);
  }
  function button() {
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      const permalink = article.querySelector('time')?.closest('a');
      if (permalink?.pathname.replace(/\/$/, '').split('/').slice(-2).join('/') !== 'status/' + tweetId) continue;
      return article.querySelector(`[data-testid="${off}"],[data-testid="${on}"]`);
    }
    return null;
  }
  const target = await waitFor(button, detail ? 12000 : 0);
  if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return 'missing';
  const expected = desired ? on : off;
  if (target.dataset.testid === expected) return 'done';
  const operation = desired ? add : remove;
  let completed = false;
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (new URL(entry.name, location.href).pathname.endsWith('/' + operation) &&
          (!entry.responseStatus || entry.responseStatus < 400)) completed = true;
    }
  });
  observer.observe({ type: 'resource' });
  try {
    target.click();
    if (action === 'retweet') {
      const confirm = await waitFor(() => document.querySelector('[data-testid="retweetConfirm"],[data-testid="unretweetConfirm"]'), 4000);
      if (!confirm) return 'unconfirmed';
      confirm.click();
    }
    // Keep the page alive through the site's write, including an optimistic button update.
    const confirmed = await waitFor(() => completed && button()?.dataset.testid === expected, 12000);
    return confirmed ? 'done' : 'unconfirmed';
  } finally {
    observer.disconnect();
  }
}

async function performTweetAction(feed, partition, tweetId, action, desired, onOpenDetail) {
  if (!/^\d+$/.test(tweetId)) throw new Error('无效的推文编号');
  function run(view, detail) {
    const args = [String(tweetId), action, desired, detail].map(value => JSON.stringify(value)).join(',');
    return view.executeJavaScript(`(${setTweetButton.toString()})(${args})`);
  }
  let result;
  try {
    result = await run(feed, false);
  } catch {
    // The feed can navigate while the reel remains open. The fallback sets an explicit state.
    result = 'missing';
  }
  if (result !== 'missing') return result;

  onOpenDetail();
  const view = document.createElement('webview');
  view.setAttribute('partition', partition);
  view.setAttribute('aria-hidden', 'true');
  view.tabIndex = -1;
  view.style.cssText = 'position:fixed;left:-2000px;top:0;width:800px;height:700px;pointer-events:none';
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('原帖加载超时')), 35000);
      view.addEventListener('did-fail-load', event => {
        if (event.isMainFrame && event.errorCode !== -3) reject(new Error('无法加载原帖'));
      });
      view.addEventListener('dom-ready', () => {
        view.setAudioMuted(true);
        run(view, true).then(resolve, reject);
      }, { once: true });
      view.src = 'https://x.com/i/status/' + tweetId;
      document.body.appendChild(view);
    });
  } finally {
    clearTimeout(timeout);
    view.remove();
  }
}
