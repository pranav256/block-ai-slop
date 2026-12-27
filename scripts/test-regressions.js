const community = require('./engine-test-context')(['textNormalization', 'communityEngine']).window.NoSlopCommunity;
community.init(['@MyChannel'], [], [], ['@HumanChannel']);

if (!community.isChannelBlocked('MyChannel').blocked) {
  throw new Error('User block override failed');
}
if (community.isChannelBlocked('Unknown Channel').blocked) {
  throw new Error('Unknown channel was directly blocked');
}
if (!community.isChannelAllowed('Human Channel', '/@HumanChannel')) {
  throw new Error('User allowlist failed');
}

console.log('Statistical blocking regressions passed.');
