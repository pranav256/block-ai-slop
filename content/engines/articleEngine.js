(() => {
  'use strict';

  const [bias, weights] = window.NoSlopArticleModel;
  const scores = new Map(Object.entries(weights));
  const disclosure = /^(?:(?:disclosure|editor's note): )?(?:(?:this|the) (?:article|post|blog post|story|text) (?:was |is |has been )?(?:entirely |fully )?)?(?:ai[- ]generated(?: (?:article|post|content))?|(?:written|generated|created|authored) (?:by|with|using) (?:an? )?(?:ai(?: language model)?|artificial intelligence|chatgpt|gpt-\d(?:\.\d)?|google gemini))$/;
  const english = /^(?:the|a|an|and|of|to|for|with|from|that|is|are|was|as|it|this|in|on|you|we|your|they|my|have|but|can|will|not|be)$/;

  function classify(value) {
    const sample = value.slice(0, 12000);
    const text = window.NoSlopText.normalizeText(sample);
    if (/generated|written|created|authored/.test(text)) {
      for (const line of sample.split(/\n|[.!?](?=\s|$)/)) {
        if (line.length < 150 && disclosure.test(window.NoSlopText.normalizeText(line))) return 'AI authorship disclosed';
      }
    }

    // Count every word for eligibility, but score each token only once.
    const seen = new Set();
    const tokens = /[a-z]+(?:'[a-z]+)?|[.,:;!?()]/g;
    let score = bias, words = 0, grammar = 0, distinct = 0;
    for (let i = 0; i < 400; i++) {
      const match = tokens.exec(text);
      if (!match) break;
      const token = match[0];
      const word = token.charCodeAt(0) >= 97;
      if (word) {
        words++;
        if (english.test(token)) grammar++;
      }
      if (seen.has(token)) continue;
      seen.add(token);
      if (word) distinct++;
      score += scores.get(token) || 0;
    }
    if (words < 80 || distinct < 35 || grammar < words / 10) return null;
    return score >= 400 ? 'Possible AI writing (local text model)' : null;
  }

  window.NoSlopArticle = { classify };
})();
