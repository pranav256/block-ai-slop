/** Exact community matches, local overrides and curated channel names. */
(() => {
  'use strict';
  const scope = globalThis.window ?? globalThis;
  const normalize = scope.NoSlopText.normalizeChannel;
  const SEEDED_DRAMA_MILLS = new Set([
    "nov drama",
    "velvet romance",
    "drama diary",
    "tempting dramas",
    "next episode drama",
    "dunvaris",
    "hero ai dramas",
    "hero al dramas",
    "tale time",
    "tale time66",
    "ai drama",
    "ai dramas",
    "ai stories",
    "ai story",
    "ai chronicles",
    "ai cinema",
    "cinema ai",
    "ai animation hub",
    "daily ai recap",
    "daily facts sphere",
    "mystery ai stories",
    "curiosity ai",
    "wonder drama",
    "wonder dramas",
    "billionaire tales ai",
    "mafia drama hub",
    "ai history hub",
    "ai facts daily",
    "synthetic cinema",
    "mythology ai",
    "ai scary stories",
    "reddit ai stories",
    "dramabox",
    "shortmax",
    "reelshort",
    "dramawave",
    "snackshort",
    "goodshort",
    "moboreels",
    "kalos tv",
    "sereal+",
    "netshort",
    "everlight drama",
    "shorttv",
    "flextv",
    "starlet tv",
    "playlet",
    "microdrama",
    "vigloo",
    "shortswave",
    "minishort",
    "stoic mindset ai",
    "dark mindset daily",
    "shadow wisdom ai",
    "sigma mindset daily",
    "dark psychology daily",
    "wisdom pulse ai",
    "stoic matrix",
    "ancient stoic ai",
    "cosmo space ai",
    "mystery space hub",
    "facts pulse ai",
    "reddit stories daily",
    "reddit updates ai",
    "ai music hub",
    "ai hustle lab"
  ]);

  let userBlockedChannels = new Set();
  let allowedChannels = new Set();
  let remote = [];
  let remoteBlockedVideos = new Set();

  // The worker builds these once per list. Hashes select a bucket, never a match.
  function bucket(key) {
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
    return hash & 4095;
  }

  function buildIndex(channels) {
    const buckets = Array(4096).fill('\n');
    for (const channel of channels) {
      const key = identity(channel);
      if (key && key !== ':') buckets[bucket(key)] += key + '\n';
    }
    return { buckets };
  }

  function contains(key) {
    return remote[bucket(key)]?.includes('\n' + key + '\n');
  }

  function identity(value) {
    if (typeof value !== 'string') return '';
    const raw = value.trim().replace(/^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com(?=\/)/i, '').split(/[?#]/)[0].replace(/\/+$/, '');
    const id = raw.match(/^\/channel\/(UC[a-zA-Z0-9_-]{22})(?:\/.*)?$/) || raw.match(/^(UC[a-zA-Z0-9_-]{22})$/);
    if (id) return '#' + id[1];
    const handle = raw.match(/^\/?@([^/]+)(?:\/.*)?$/);
    if (handle) {
      let decoded = handle[1];
      try { decoded = decodeURIComponent(decoded); } catch { /* Keep malformed encodings literal. */ }
      return '@' + decoded.normalize('NFKC').toLowerCase().replace(/[%\n]/g, ch => ch === '%' ? '%25' : '%0A');
    }
    return raw && !raw.startsWith('/') && !raw.includes('://') ? ':' + normalize(raw) : '';
  }

  function personalMatch(entries, channelName, channelHref) {
    if (!entries.size) return false;
    if (entries.has(identity(channelHref))) return true;
    if (entries.has(identity(channelName))) return true;
    // Preserve name-only matching for old personal @handle entries when links are absent.
    return !channelHref && entries.has(identity(`@${channelName || ''}`));
  }

  function initCommunityEngine(userList = [], remoteChannels = [], remoteVideos = [], allowedList = []) {
    const personal = list => new Set((Array.isArray(list) ? list : []).map(identity).filter(Boolean));
    userBlockedChannels = personal(userList);
    allowedChannels = personal(allowedList);
    remoteBlockedVideos = new Set(Array.isArray(remoteVideos) ? remoteVideos.filter(id => typeof id === 'string') : []);
    if (remoteChannels !== null) {
      // Existing installations may still have the raw array during migration.
      const index = Array.isArray(remoteChannels) ? buildIndex(remoteChannels) : remoteChannels;
      remote = Array.isArray(index?.buckets) ? index.buckets : [];
    }
    scope.NoSlopSemantic?.initializeDefaults?.();
  }

  function isChannelAllowed(channelName, channelHref = '') {
    return personalMatch(allowedChannels, channelName, channelHref);
  }

  function isUserChannelBlocked(channelName, channelHref = '') {
    return personalMatch(userBlockedChannels, channelName, channelHref);
  }

  function isChannelBlocked(channelName, channelHref = '') {
    const rawName = (channelName || '').toLowerCase().trim();
    const normName = normalize(channelName);

    // 1. Check user blacklisted channels (Highest Priority)
    if (isUserChannelBlocked(channelName, channelHref)) {
      return { blocked: true, source: 'User Blacklist' };
    }

    // 2. Check seeded drama & slop mills
    if (SEEDED_DRAMA_MILLS.has(rawName) || SEEDED_DRAMA_MILLS.has(normName)) {
      return { blocked: true, source: 'Curated Drama Mill' };
    }

    // 3. Check community channel names
    if (normName && contains(':' + normName)) {
      return { blocked: true, source: 'Community Blocklist Name' };
    }

    // 4. Check channel handle and ID from href
    const key = identity(channelHref);
    if (key[0] === '@' && contains(key)) {
      return { blocked: true, source: 'Community Blocklist Handle' };
    }
    if (key[0] === '#' && contains(key)) {
      return { blocked: true, source: 'Community Blocklist ID' };
    }

    return { blocked: false };
  }

  function isVideoBlocked(videoId) {
    if (!videoId) return false;
    return remoteBlockedVideos.has(videoId);
  }

  scope.NoSlopCommunity = {
    buildIndex,
    init: initCommunityEngine,
    isChannelAllowed,
    isUserChannelBlocked,
    isChannelBlocked,
    isVideoBlocked
  };
})();
