const fs = require('node:fs');
const vm = require('node:vm');

module.exports = function loadEngines(names = ['textNormalization', 'semanticEngine', 'communityEngine', 'scoringEngine']) {
  const sandbox = vm.createContext({ window: {}, console });
  for (const name of names) {
    vm.runInContext(fs.readFileSync(`content/engines/${name}.js`, 'utf8'), sandbox);
  }
  return sandbox;
};
