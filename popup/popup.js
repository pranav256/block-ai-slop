/** Popup settings, local counters and personal channel lists. */

document.addEventListener('DOMContentLoaded', () => {
  const masterToggle = document.getElementById('masterToggle');
  const statusBadge = document.getElementById('statusBadge');
  const tabCountEl = document.getElementById('tabCount');
  const totalCountEl = document.getElementById('totalCount');

  const toggles = [
    ['engineScoring', document.getElementById('toggleEngineScoring'), true],
    ['engineCommunity', document.getElementById('toggleEngineCommunity'), true],
    ['engineAudioScript', document.getElementById('toggleEngineAudioScript'), true],
    ['blockShorts', document.getElementById('toggleShorts'), false],
    ['placeholderMode', document.getElementById('togglePlaceholder'), false]
  ];
  const segmentBtns = document.querySelectorAll('.segment-btn');

  // Training Data Sync Elements
  const communityCountBadge = document.getElementById('communityCountBadge');
  const syncNowBtn = document.getElementById('syncNowBtn');
  const syncStatus = document.getElementById('syncStatus');
  const lastSyncTime = document.getElementById('lastSyncTime');

  const renderChannels = channelEditor('blockedChannels', 'channelList', 'newChannelInput', 'addChannelBtn');
  const renderAllowedChannels = channelEditor('allowedChannels', 'allowedChannelList', 'newAllowedChannelInput', 'addAllowedChannelBtn');

  const resetDefaultsBtn = document.getElementById('resetDefaultsBtn');
  let currentSettings = {};

  function init() {
    chrome.storage.sync.get(null, (data) => {
      currentSettings = data || {};

      const isEnabled = currentSettings.enabled !== false;
      masterToggle.checked = isEnabled;
      updateStatusDisplay(isEnabled);

      for (const [key, input, defaultOn] of toggles) {
        input.checked = defaultOn ? currentSettings[key] !== false : Boolean(currentSettings[key]);
      }
      const sensitivity = currentSettings.sensitivity || 'balanced';
      segmentBtns.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.val === sensitivity);
      });

      chrome.storage.local.get(['stats', 'communityCount', 'lastCommunitySync'], (localData) => {
        const total = localData?.stats?.totalBlocked || currentSettings.stats?.totalBlocked || 0;
        totalCountEl.textContent = total.toLocaleString();
        const remoteCount = localData?.communityCount || 0;
        communityCountBadge.textContent = `${remoteCount.toLocaleString()} Entries`;

        syncStatus.textContent = remoteCount ? 'Community list ready' : 'Waiting for first sync';
        if (localData?.lastCommunitySync) {
          const syncDate = new Date(localData.lastCommunitySync);
          lastSyncTime.textContent = `Synced: ${syncDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        }
      });

      renderChannels(currentSettings.blockedChannels || []);
      renderAllowedChannels(currentSettings.allowedChannels || []);
    });

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs?.[0]?.id) {
        showArticleFilter(tabs[0]);
        showTabCount(tabs[0].id);
      }
    });
  }

  function showTabCount(tabId) {
    chrome.tabs.sendMessage(tabId, { action: 'getTabCount' }, response => {
      tabCountEl.textContent = chrome.runtime.lastError ? '0' : (response?.count ?? 0).toLocaleString();
    });
  }

  async function showArticleFilter(tab) {
    if (!/^https?:/.test(tab.url)) return;
    const { protocol, hostname } = new URL(tab.url);
    if (/(^|\.)(youtube|ytimg)\.com$/.test(hostname) || hostname === 'chromewebstore.google.com') return;
    const match = protocol + '//' + hostname + '/*';
    const input = document.getElementById('toggleArticles');
    const status = document.getElementById('articleStatus');
    const help = 'Checks English posts of 80+ words and AI labels locally. It can miss posts or hide human writing. Use Show post to read a match.';
    document.getElementById('articleSection').hidden = false;
    document.getElementById('articleSite').textContent = protocol + '//' + hostname;
    status.textContent = help;
    try {
      const scripts = await chrome.scripting.getRegisteredContentScripts();
      input.checked = scripts.some(script => script.id.startsWith('articles-') && script.matches.includes(match));
    } catch {
      status.textContent = 'Could not check site access. Reopen NoSlop to try again.';
      return;
    }
    input.disabled = false;
    input.onchange = async () => {
      const enabled = input.checked;
      input.disabled = true;
      status.textContent = enabled ? 'Waiting for site access…' : 'Restoring posts…';
      try {
        const result = await chrome.runtime.sendMessage({ action: 'setArticleSite', match, enabled });
        if (result?.denied) {
          input.checked = false;
          status.textContent = 'Site access declined. Articles will stay visible.';
          return;
        }
        if (!result?.ok) throw Error('Site change failed');
        if (result.accessRemains) status.textContent = 'Filtering is off. Review site access in your browser settings.';
        else status.textContent = result.refresh ? 'Reload this page to start filtering.' : help;
        showTabCount(tab.id);
      } catch {
        input.checked = !enabled;
        status.textContent = 'Could not change the filter. Check site access and try again.';
      } finally {
        input.disabled = false;
      }
    };
  }

  function updateStatusDisplay(isEnabled) {
    statusBadge.textContent = isEnabled ? 'Active' : 'Paused';
    statusBadge.classList.toggle('paused', !isEnabled);
  }

  masterToggle.addEventListener('change', () => {
    const isEnabled = masterToggle.checked;
    updateStatusDisplay(isEnabled);
    chrome.storage.sync.set({ enabled: isEnabled });
  });

  for (const [key, input] of toggles) {
    input.addEventListener('change', () => chrome.storage.sync.set({ [key]: input.checked }));
  }

  segmentBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      segmentBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      chrome.storage.sync.set({ sensitivity: btn.dataset.val });
    });
  });

  syncNowBtn.addEventListener('click', () => {
    syncStatus.textContent = 'Syncing from GitHub...';
    chrome.runtime.sendMessage({ action: 'syncTrainingData' }, (response) => {
      if (response && response.success) {
        syncStatus.textContent = 'Connected & Synced';
        lastSyncTime.textContent = 'Just now';
        communityCountBadge.textContent = `${(response.count || 0).toLocaleString()} Entries`;
      } else {
        syncStatus.textContent = 'Sync failed. Try again later.';
      }
    });
  });

  const exportReportsBtn = document.getElementById('exportReportsBtn');
  if (exportReportsBtn) {
    exportReportsBtn.addEventListener('click', () => {
      chrome.storage.local.get(['reportedSlopQueue'], (data) => {
        const queue = Array.isArray(data.reportedSlopQueue) ? data.reportedSlopQueue : [];
        if (queue.length === 0) {
          alert('No queued reports yet. When you click "Report Slop" on any YouTube card, they will be saved here.');
          return;
        }
        const jsonStr = JSON.stringify(queue, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `noslop-reports-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      });
    });
  }

  function channelEditor(key, listId, inputId, buttonId) {
    const listEl = document.getElementById(listId);
    const input = document.getElementById(inputId);
    const allowed = key === 'allowedChannels';
    function render(channels) {
      listEl.replaceChildren();
      if (!Array.isArray(channels) || !channels.length) {
        const empty = document.createElement('span');
        empty.className = 'empty-state';
        empty.textContent = allowed ? 'No allowlisted channels.' : 'No custom blocked channels. Curated list is active.';
        listEl.append(empty);
        return;
      }
      channels.forEach((channel, index) => {
        const item = document.createElement('div');
        item.className = 'channel-item';
        const label = document.createElement('span');
        label.textContent = channel;
        const remove = document.createElement('button');
        remove.className = 'channel-delete-btn';
        remove.type = 'button';
        remove.title = allowed ? `Remove allowlist entry "${channel}"` : `Unblock "${channel}"`;
        remove.setAttribute('aria-label', remove.title);
        remove.innerHTML = `<svg viewBox="0 0 24 24">${allowed
          ? '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>'
          : '<polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>'}</svg>`;
        remove.addEventListener('click', () => {
          const next = channels.filter((_, itemIndex) => itemIndex !== index);
          chrome.storage.sync.set({ [key]: next }, () => render(next));
        });
        item.append(label, remove);
        listEl.append(item);
      });
    }
    function add() {
      const value = input.value.trim();
      if (!value) return;
      chrome.storage.sync.get(key, data => {
        const channels = Array.isArray(data[key]) ? data[key] : [];
        const duplicate = allowed ? channels.some(item => item.toLowerCase() === value.toLowerCase()) : channels.includes(value);
        if (duplicate) return;
        channels.push(value);
        chrome.storage.sync.set({ [key]: channels }, () => { render(channels); input.value = ''; });
      });
    }
    document.getElementById(buttonId).addEventListener('click', add);
    input.addEventListener('keydown', event => { if (event.key === 'Enter') add(); });
    return render;
  }

  resetDefaultsBtn.addEventListener('click', () => {
    if (confirm('Reset YouTube filters and channel rules and resume NoSlop?')) {
      chrome.storage.sync.set({
        enabled: true,
        engineScoring: true,
        sensitivity: 'balanced',
        engineCommunity: true,
        engineAudioScript: true,
        blockShorts: false,
        placeholderMode: false,
        blockedChannels: [],
        allowedChannels: []
      }, () => {
        init();
      });
    }
  });

  init();
});
