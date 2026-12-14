import { digitalStrategyCredit, digitalStrategyOriginal } from "./digital-strategy-credit.ts";

export const ottomBenchmarkPage = "https://ottom.io/benchmarks/all";
export const ottomCredit = {
  source: "Ottom · AI 购物路径基准",
  owner: "Ottom",
  license: "CC BY 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  guidanceUrl: "https://ottom.io/terms",
  adaptation: "本站中文整理",
};
export const ottomSourceName = `${ottomCredit.source}（${ottomCredit.license}，中文整理）`;

export const woocommerceTaggedFiles = "https://plugins.svn.wordpress.org/woocommerce/tags/";
export const woocommerceCredit = {
  source: "WooCommerce 官方稳定版",
  owner: "Copyright 2015 by the contributors",
  license: "GPLv3 或更新版本",
  licenseUrl: "https://www.gnu.org/licenses/gpl-3.0.html",
  guidanceUrl: "https://developer.woocommerce.com/releases/",
  adaptation: "本站整理的中文摘要",
};
export const woocommerceSourceName = `${woocommerceCredit.source}（${woocommerceCredit.license}）`;

export function licensedOriginal(source: string, url: string, originalTitle: string) {
  const european = digitalStrategyOriginal(source, url, originalTitle);
  if (european) return { ...european, ...digitalStrategyCredit };
  const title = originalTitle.trim();
  if (source === woocommerceSourceName && title && url.startsWith(woocommerceTaggedFiles)
      && /^\d{1,4}\.\d{1,4}\.\d{1,4}\/readme\.txt$/.test(url.slice(woocommerceTaggedFiles.length))) {
    return { title, url, ...woocommerceCredit };
  }
  const version = url.startsWith(ottomBenchmarkPage + "/") ? url.slice(ottomBenchmarkPage.length + 1) : "";
  if ((source !== ottomCredit.source && source !== ottomSourceName) || !title || !/^v[1-9]\d*\.0\.0$/.test(version)) return null;
  return { title, url, ...ottomCredit };
}
