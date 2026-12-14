// ECHO HOT 电商产业知识。类别 key 是公开接口与网址身份，上线后保持稳定。
export const CATEGORIES = [
  { key: "platform-rules", tagColor: "indigo", label: "平台规则与政策", section: "平台规则与政策", guide: "电商平台发布或修订的入驻、经营、佣金、履约、售后和治理规则。政府法规归监管合规，流量操作方法归运营增长。" },
  { key: "operations-growth", tagColor: "turquoise", label: "运营增长与流量", section: "运营增长与流量", guide: "搜索推荐、投放、直播、内容、转化、会员和私域的机制变化或可复用运营方法。品牌定位与传播战略归品牌营销。" },
  { key: "brand-marketing", tagColor: "purple", label: "品牌与营销", section: "品牌与营销", guide: "品牌定位、营销策略、渠道组合与消费者沟通，须有具体事实或方法；不收纯促销广告。" },
  { key: "product-trends", tagColor: "orange", label: "商品与消费趋势", section: "商品与消费趋势", guide: "品类、商品、消费需求与购物行为的变化，有出处的市场数据与产品趋势。单纯品牌宣传不等于趋势。" },
  { key: "supply-chain", tagColor: "blue", label: "供应链与物流", section: "供应链与物流", guide: "采购、制造、库存、仓储、配送、逆向物流和履约服务的变化及实践。跨境准入或关税归跨境或合规。" },
  { key: "cross-border", tagColor: "cyan", label: "跨境电商", section: "跨境电商", guide: "海外市场、跨境平台、出海经营、支付、通关与本地化。明确政府法律和税务结论以监管合规为主。" },
  { key: "digital-commerce", tagColor: "green", label: "产业互联网与数字化", section: "产业互联网与数字化", guide: "B2B交易、企业服务、零售数字化、ERP、SaaS和数据基础设施的实质变化。AI核心能力归AI与电商技术。" },
  { key: "ai-commerce", tagColor: "violet", label: "AI 与电商技术", section: "AI 与电商技术", guide: "AI在选品、素材、客服、广告、搜索、经营分析等电商环节的具体应用、产品或研究。泛AI新闻而无电商关联不在此类。" },
  { key: "industry", tagColor: "orange", label: "资本、融资与企业动态", section: "资本、融资与企业动态", guide: "电商产业的融资、并购、财报、组织人事、合作和企业经营动作。平台规则和政府法规分别归对应类别。" },
  { key: "compliance", tagColor: "red", label: "监管、税务与合规", section: "监管、税务与合规", guide: "政府监管、税务、法律、知识产权、数据与消费者权益的正式文件、执法和可核查解读。不能把媒体推断当成生效义务。" },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

// 电商不存在统一的“新模型发布”报头指标。
export const RELEASE: { category: string; tag: string; unit: string } | null = null;
export const PLAIN_TERMS: readonly string[] = ["电商", "零售", "供应链", "物流", "跨境", "ai", "api", "erp", "saas", "gmv", "sku", "b2b", "b2c", "ceo", "ipo"];

// 保留框架既有七类内容形态和评分权重，不能把十个阅读类别当作评分类型。
export const ITEM_TYPES = ["model_release", "product_launch", "tool_or_prompt", "research_paper", "industry_event", "opinion_analysis", "tutorial_explainer"] as const;
export const CATEGORY_TAGS = ["规则更新", "运营实践", "品牌营销", "消费趋势", "供应链物流", "跨境经营", "产品更新", "模型发布", "论文/研究", "教程/实践", "观点分析", "评测/基准", "行业动态", "政策/监管", "其他"] as const;
export const TOPIC_TAGS = ["搜索推荐", "广告投放", "直播电商", "内容电商", "私域会员", "选品", "定价", "转化", "售后", "仓储履约", "出海", "支付", "B2B", "ERP/SaaS", "AI应用", "数据安全", "知识产权", "税务"] as const;
export const ENTITY_TAGS = ["京东", "淘宝天猫", "拼多多", "抖音电商", "快手", "小红书", "微信小店", "美团", "Amazon", "Temu", "TikTok Shop", "Shopee"] as const;
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  规则: "规则更新", 平台规则: "规则更新", 教程: "教程/实践", 指南: "教程/实践", 技巧: "运营实践", 玩法: "运营实践", 趋势: "消费趋势", 观点: "观点分析",
  融资: "行业动态", 收购: "行业动态", 并购: "行业动态", 合作: "行业动态", 政策: "政策/监管", 监管: "政策/监管", 法规: "政策/监管",
  论文: "论文/研究", 研究: "论文/研究", 产品: "产品更新", 物流: "供应链物流", 跨境: "跨境经营", 淘宝: "淘宝天猫", 天猫: "淘宝天猫", 亚马逊: "Amazon", 京东商城: "京东", 抖音: "抖音电商", AI: "AI应用",
};

export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[] }> = {
  jd: { name: "京东", displayTag: "京东", aliases: ["京东", "JD.com"], orgNames: ["京东集团", "京东", "JD.com"] },
  "taobao-tmall": { name: "淘宝天猫", displayTag: "淘宝天猫", aliases: ["淘宝", "天猫", "Taobao", "Tmall", "淘天"], orgNames: ["淘天集团", "淘宝天猫", "淘宝", "天猫"] },
  pinduoduo: { name: "拼多多", displayTag: "拼多多", aliases: ["拼多多", "Pinduoduo"], orgNames: ["拼多多", "Pinduoduo"] },
  douyin: { name: "抖音电商", displayTag: "抖音电商", aliases: ["抖音电商", "抖店", "Douyin"], orgNames: ["抖音电商", "抖店"] },
  kuaishou: { name: "快手", displayTag: "快手", aliases: ["快手", "快手电商", "Kuaishou"], orgNames: ["快手", "快手电商"] },
  xiaohongshu: { name: "小红书", displayTag: "小红书", aliases: ["小红书", "Xiaohongshu", "RedNote"], orgNames: ["小红书"] },
  "weixin-store": { name: "微信小店", displayTag: "微信小店", aliases: ["微信小店"] },
  meituan: { name: "美团", displayTag: "美团", aliases: ["美团", "Meituan"] },
  amazon: { name: "Amazon", displayTag: "Amazon", aliases: ["Amazon", "亚马逊"], orgNames: ["Amazon", "亚马逊"] },
  temu: { name: "Temu", displayTag: "Temu", aliases: ["Temu"], orgNames: ["Temu"] },
  "tiktok-shop": { name: "TikTok Shop", displayTag: "TikTok Shop", aliases: ["TikTok Shop", "TikTok电商", "TikTok 电商"], orgNames: ["TikTok Shop"] },
  shopee: { name: "Shopee", displayTag: "Shopee", aliases: ["Shopee", "虾皮"], orgNames: ["Shopee", "虾皮"] },
};

const platformNames = new Map(Object.values(ENTITIES).flatMap(({ name, aliases, orgNames }) =>
  [name, ...aliases, ...(orgNames ?? [])].map(alias => [alias.toLowerCase(), name] as const)));
for (const [alias, name] of Object.entries(TAG_SYNONYMS)) {
  if (platformNames.has(name.toLowerCase())) platformNames.set(alias.toLowerCase(), name);
}

export function canonicalPlatformName(platform: string) {
  return platformNames.get(platform.toLowerCase()) ?? platform;
}

export function matchesNamedPlatform(label: string, platform: string) {
  const name = canonicalPlatformName(platform);
  // A compound label names each participant explicitly. Do not infer from prose.
  return label === platform || label.split(" · ").some(part => canonicalPlatformName(part) === name);
}

// 不把母公司与兄弟平台自动当作同一主体，避免把一条规则扩展到全部平台。
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "jd", name: "京东", patterns: [/京东|\bJD\.com\b/i] },
  { id: "taobao-tmall", name: "淘宝天猫", patterns: [/淘宝|天猫|淘天|\btaobao\b|\btmall\b/i] },
  { id: "pinduoduo", name: "拼多多", patterns: [/拼多多|\bpinduoduo\b/i] },
  { id: "douyin", name: "抖音电商", patterns: [/抖音|抖店|\bdouyin\b/i] },
  { id: "kuaishou", name: "快手", patterns: [/快手|\bkuaishou\b/i] },
  { id: "xiaohongshu", name: "小红书", patterns: [/小红书|\bxiaohongshu\b|\brednote\b/i] },
  { id: "weixin-store", name: "微信小店", patterns: [/微信小店/] },
  { id: "meituan", name: "美团", patterns: [/美团|\bmeituan\b/i] },
  { id: "amazon", name: "Amazon", patterns: [/亚马逊|\bamazon\b/i] },
  { id: "temu", name: "Temu", patterns: [/\btemu\b/i] },
  { id: "tiktok-shop", name: "TikTok Shop", patterns: [/\btiktok\s*shop\b|TikTok\s*电商/i] },
  { id: "shopee", name: "Shopee", patterns: [/\bshopee\b|虾皮/i] },
];
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "weixin-store", domains: ["store.weixin.qq.com"] }, { entityId: "meituan", domains: ["meituan.com"] },
  { entityId: "jd", domains: ["jd.com"] }, { entityId: "taobao-tmall", domains: ["taobao.com", "tmall.com"] },
  { entityId: "pinduoduo", domains: ["pinduoduo.com"] }, { entityId: "douyin", domains: ["douyinec.com"] },
  { entityId: "kuaishou", domains: ["kuaishou.com"] }, { entityId: "xiaohongshu", domains: ["xiaohongshu.com"] },
  { entityId: "amazon", domains: ["amazon.com"] }, { entityId: "temu", domains: ["temu.com"] },
  { entityId: "tiktok-shop", domains: ["shop.tiktok.com"] }, { entityId: "shopee", domains: ["shopee.com"] },
];
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [];
