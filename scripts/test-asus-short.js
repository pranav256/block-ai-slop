const sandbox = require('./engine-test-context')(['communityEngine', 'scoringEngine']);

const calculateScore = sandbox.window.NoSlopScoring.calculateScore;

const metaAsus = {
  title: 'ASUS Expertbook P1 Intel Core 5 210H - Best laptops under ₹60,000 🔥 #Laptop',
  fullUntruncatedTitle: 'ASUS Expertbook P1 Intel Core 5 210H - Best laptops under ₹60,000 🔥 #Laptop',
  channelName: 'Techy Imran',
  channelHref: '/@TechyImran',
  videoId: '1GpyOA5SdAE',
  isVerified: false,
  isShort: true,
  snippet: 'ASUS Expertbook P1 Intel Core 5 210H - Best laptops under ₹60,000 🔥 #Laptop',
  cardText: 'ASUS Expertbook P1 Intel Core 5 210H - Best laptops under ₹60,000 🔥 #Laptop Techy Imran',
  badgeText: ''
};

const res = calculateScore(metaAsus, { sensitivityThreshold: 0.50 });
console.log('ASUS Short Evaluation:');
console.log('  Score:', res.score);
console.log('  isBlocked:', res.isBlocked);
console.log('  Reasons:', res.reasons);
