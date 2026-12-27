(() => {
  'use strict';
  if (window.NoSlopArticles) return;
  window.NoSlopArticles = true;

  const selector = 'article, [role="article"], [itemprop~="articleBody"], .article-body, .article-content, .entry-content, .post-content, ' +
    '.wp-block-post-content, .post-body, shreddit-post, [data-testid="tweetText"], .feed-shared-update-v2__description';
  const ignore = 'nav, aside, form, blockquote, q, code, pre, script, style, noscript, button, textarea, select, ' +
    '[hidden], [aria-hidden="true"], [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const hidden = new Map();
  const revealed = new WeakMap();
  const pending = new Set();
  let timer;
  let reconcile = false;

  function readPost(post) {
    const walker = document.createTreeWalker(post, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      return node.matches(ignore) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    });
    let text = '', previous;
    while (text.length < 12000 && walker.nextNode()) {
      const node = walker.currentNode;
      const block = node.parentElement.closest('p, div, li, header, footer, section, h1, h2, h3');
      if (previous !== block && text) text += '\n';
      previous = block;
      text += node.data.slice(0, 12000 - text.length).replace(/\s+/g, ' ');
    }
    return text;
  }

  function restore(post) {
    const state = hidden.get(post);
    if (!state) return;
    state.notice.remove();
    if (post.style.display === 'none') post.style.setProperty('display', state.display, state.priority);
    hidden.delete(post);
  }

  function syncCount(added = 0) {
    chrome.runtime.sendMessage({ action: 'tabCountSync', count: hidden.size, added });
  }

  function check(post) {
    if (!post.isConnected || post === document.body || post === document.documentElement ||
        post.closest(ignore) || post.isContentEditable || post.querySelector(selector) ||
        post.querySelector('textarea, [role="textbox"], [contenteditable]:not([contenteditable="false"])')) return restore(post);
    const state = hidden.get(post);
    if (!state && post.style.display === 'none') return;
    const text = readPost(post);
    if (revealed.get(post) === text) return;
    revealed.delete(post);
    const reason = window.NoSlopArticle.classify(text);
    if (!reason) return restore(post);
    if (state) {
      state.label.textContent = 'NoSlop · ' + reason;
      return;
    }

    const notice = document.createElement('div');
    notice.className = 'noslop-article';
    const panel = document.createElement('div');
    panel.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;margin:6px 0;border:1px solid GrayText;border-radius:8px;background:Canvas;color:CanvasText;font:14px/1.5 system-ui';
    const label = document.createElement('span');
    label.textContent = 'NoSlop · ' + reason;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Show post';
    button.style.cssText = 'cursor:pointer;font:inherit;padding:4px 10px;border:1px solid;border-radius:5px;background:ButtonFace;color:ButtonText';
    button.addEventListener('click', () => {
      revealed.set(post, readPost(post));
      restore(post);
      const focusable = post.hasAttribute('tabindex');
      if (!focusable) post.tabIndex = -1;
      post.focus({ preventScroll: true });
      if (!focusable) post.addEventListener('blur', () => post.removeAttribute('tabindex'), { once: true });
      syncCount();
    });
    panel.append(label, button);
    notice.attachShadow({ mode: 'open' }).append(panel);
    hidden.set(post, { notice, label, display: post.style.display, priority: post.style.getPropertyPriority('display') });
    post.before(notice);
    post.style.setProperty('display', 'none', 'important');
    return true;
  }

  function collect(root) {
    if (root.matches?.(selector)) pending.add(root);
    root.querySelectorAll(selector).forEach(post => pending.add(post));
  }

  function flush() {
    timer = null;
    const count = hidden.size;
    if (reconcile) {
      reconcile = false;
      for (const [post, state] of hidden) {
        if (!post.isConnected) restore(post);
        else if (post.previousSibling !== state.notice) post.before(state.notice);
      }
    }
    let added = 0;
    for (const post of pending) if (check(post)) added++;
    pending.clear();
    if (added || count !== hidden.size) syncCount(added);
  }

  const observer = new MutationObserver(records => {
    for (const record of records) {
      const element = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
      const post = element?.closest(selector);
      if (post) pending.add(post);
      if (record.type === 'attributes') collect(element);
      if (record.type !== 'childList') continue;
      for (const node of record.addedNodes) if (node.nodeType === Node.ELEMENT_NODE) collect(node);
      if (!hidden.size || reconcile) continue;
      if (hidden.has(record.nextSibling) && record.nextSibling.previousSibling !== hidden.get(record.nextSibling).notice) reconcile = true;
      for (const node of record.removedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE && (hidden.has(node) || node.matches('.noslop-article') ||
            node.querySelector(selector + ', .noslop-article'))) reconcile = true;
      }
    }
    if (!timer && (pending.size || reconcile)) timer = setTimeout(flush, 16);
  });

  function enable(enabled) {
    if (enabled) {
      collect(document);
      flush();
      observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributeFilter: ['contenteditable'] });
    } else {
      observer.disconnect();
      clearTimeout(timer);
      timer = null;
      reconcile = false;
      pending.clear();
      for (const post of hidden.keys()) restore(post);
      syncCount();
    }
  }

  function onPageShow(event) {
    if (event.persisted) syncCount();
  }

  function onChange(changes, area) {
    if (area === 'sync' && changes.enabled) enable(changes.enabled.newValue !== false);
  }

  function onMessage(message, sender, respond) {
    if (message.action === 'getTabCount') respond({ count: hidden.size });
    if (message.action === 'stopArticles' && message.match === location.protocol + '//' + location.hostname + '/*') {
      enable(false);
      window.removeEventListener('pageshow', onPageShow);
      chrome.storage.onChanged.removeListener(onChange);
      chrome.runtime.onMessage.removeListener(onMessage);
      window.NoSlopArticles = false;
      respond({ ok: true });
    }
  }

  window.addEventListener('pageshow', onPageShow);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onChange);
  chrome.storage.sync.get('enabled').then(settings => {
    if (window.NoSlopArticles) enable(settings.enabled !== false);
  });
})();
