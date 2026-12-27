const fs = require('fs');
const path = require('path');

async function buildCommunityBlocklist() {
  const [txt1, txt2, txt3] = await Promise.all([
    'https://raw.githubusercontent.com/Override92/AiSList/main/AiSList/aislist_blocklist.txt',
    'https://raw.githubusercontent.com/cevvalkoala/CevvalYoutubeAIBlocklist/main/CevvalYoutubeAIblocklist.txt',
    'https://raw.githubusercontent.com/NikoboiNFTB/DeSlop/main/block/list.txt'
  ].map(async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error('List download failed (' + response.status + '): ' + url);
    return response.text();
  }));

  const aislistEntries = txt1.split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('!'));

  const cevvalEntries = [];
  const cevvalLines = txt2.split('\n');
  for (const line of cevvalLines) {
    const m = line.match(/href\*="([^"]+)"/);
    if (m && m[1]) cevvalEntries.push(m[1].trim());
  }

  // Whitelist to strictly protect legitimate human creators and educational tech essayists
  const EXCLUSIONS = new Set([
    '@aiexplained-official',
    'aiexplained-official',
    '@aiadvantage',
    'aiadvantage',
    '@allaboutai',
    'allaboutai',
    '@mkbhd',
    'mkbhd',
    '@startalk',
    'startalk',
    '@veritasium',
    'veritasium',
    '@twominutepapers',
    'twominutepapers',
    '@lexfridman',
    'lexfridman',
    '@mattwolfe',
    'mattwolfe',
    '@neildegrassetyson',
    '@theodorabrooks'
  ]);

  const deslopEntries = txt3.split('\n')
    .map(l => l.trim().replace(/^\/@/, '@'))
    .filter(l => l && !l.startsWith('#'));

  // Local drama platforms and confirmed AI story mills
  const dramaMills = [
    "Nov Drama",
    "Hero AI Dramas",
    "Hero Al Dramas",
    "Tale Time",
    "Tale Time66",
    "AI Drama",
    "AI Dramas",
    "AI Stories",
    "AI Story",
    "AI Chronicles",
    "AI Cinema",
    "Cinema AI",
    "AI Animation Hub",
    "Daily AI Recap",
    "Daily Facts Sphere",
    "Mystery AI Stories",
    "Curiosity AI",
    "Wonder Drama",
    "Wonder Dramas",
    "Billionaire Tales AI",
    "Mafia Drama Hub",
    "AI History Hub",
    "AI Facts Daily",
    "Synthetic Cinema",
    "Mythology AI",
    "AI Scary Stories",
    "Reddit AI Stories",
    "DramaBox",
    "ShortMax",
    "ReelShort",
    "DramaWave",
    "SnackShort",
    "GoodShort",
    "MoboReels",
    "Kalos TV",
    "Sereal+",
    "NetShort",
    "Everlight Drama",
    "ShortTV",
    "FlexTV",
    "Starlet TV",
    "Playlet",
    "MicroDrama",
    "Vigloo",
    "ShortsWave",
    "MiniShort"
  ];

  const combinedSet = new Set();
  for (const entries of [dramaMills, aislistEntries, cevvalEntries, deslopEntries]) {
    if (!entries.length) throw Error('Empty blocklist source');
    for (const entry of entries) if (!EXCLUSIONS.has(entry.toLowerCase())) combinedSet.add(entry);
  }
  const sortedChannels = [...combinedSet].sort();

  console.log(`Aggregated ${sortedChannels.length} unique AI channels/handles/IDs.`);

  const targetPath = path.join(__dirname, '..', 'community-blocklist.json');
  const list = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  const [major, minor, patch] = list.version.split('.').map(Number);
  list.version = [major, minor, patch + 1].join('.');
  list.updatedAt = new Date().toISOString();
  list.channels = sortedChannels;
  list.channelsCount = sortedChannels.length;
  fs.writeFileSync(targetPath, JSON.stringify(list, null, 2), 'utf8');

  const stats = fs.statSync(targetPath);
  console.log(`Successfully wrote ${targetPath} (${(stats.size / 1024).toFixed(1)} KB)`);
}

buildCommunityBlocklist().catch(error => { console.error(error); process.exitCode = 1; });
