const words = new Intl.Segmenter("zh-CN", {granularity: "word"});

export function keywordSearch(keywords: string) {
  const query = keywords.trim().slice(0, 200);
  const terms = Array.from(words.segment(query.normalize("NFKC").toLowerCase()))
    .filter(token => token.isWordLike).map(token => token.segment);
  return {query, terms, matches(text: string) {
    const normalized = text.normalize("NFKC").toLowerCase();
    return terms.length > 0 && terms.every(term => normalized.includes(term));
  }};
}
