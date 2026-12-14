export const digitalStrategyCredit = {
  source: "欧盟委员会 · Digital Strategy",
  owner: "© European Union",
  license: "CC BY 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  guidanceUrl: "https://digital-strategy.ec.europa.eu/en/pages/legal-notice",
  adaptation: "本站中文摘要",
};

export function digitalStrategyOriginal(source: string, url: string, originalTitle: string) {
  const original = URL.parse(url);
  const title = originalTitle.trim();
  if (source !== digitalStrategyCredit.source || !title || !original || original.href !== url
      || original.origin !== "https://digital-strategy.ec.europa.eu" || original.username || original.password
      || original.search || original.hash || !/^\/en\/news\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(original.pathname)) return null;
  return { title, url: original.href };
}
