# 正式站的开放信源

登记权限前请逐项核实来源条款、地域、涉及的字段、留存期限、模型处理与展示方式。源码许可不覆盖第三方内容。下列登记命令会批量写入，核对全部来源前请只执行目录查看命令。

需要在本机保留文章、回执和可重启的正式读者站时，按[持久出版验证入口](local.md)运行。该入口与个人订阅预览分开，明确区分手动试跑与长期自动出报。

商务部网站提供国内电商、零售原创发布，香港政府新闻处提供政府邮递服务通告和指定商品的在港停止供应通知。美国源覆盖联邦贸易委员会、海关、食品营养和消费品安全机构已经刊登的电商相关文书。英国的两个栏目分别覆盖竞争与市场管理局的零售相关新闻，以及发给商家的监管公开信。Google Cloud 和 Adobe 的三个电商工具栏目追踪商品搜索、智能广告以及商户支付服务的正式版本记录。Bagisto 的开放版本文档补充网店经营工具变更，Shopware 的版本文档补充商家 AI 接入、商品与订单数据操作条件。Vercel Shop 的开放版本资料追踪 Shopify 自建店面模板的选装 AI 导购。首次登记的检查间隔为六小时。服务启动后的每日调度会按近期发稿量调整免费编辑信源的间隔，当前配置范围为 15 至 60 分钟。每条保留来源名、原刊日和原文链接。

在目标环境完成数据库迁移后，用 Node.js 24 运行下列命令。第一行仅列出栏目、入口和使用依据。第二行会在当前 DATABASE_URL 指向的库登记信源和权限。使用环境文件的部署可在 node 后加 --env-file=.env。

```sh
node scripts/public-sources/catalog.ts
node scripts/public-sources/catalog.ts --register
```

登记后在后台「信源」查看入库数量和更新时间，在「信源权限」查看依据、权限与有效期。重复登记保留已有决定，包括暂停和撤销。采集、模型地址与费用上限沿用现有部署设置。要立即试读已登记的栏目，使用现有采集命令，再由正在运行的 worker 完成相关性筛选、两轮评分和发布。

```sh
node scripts/collect.ts echo-google-ai-commerce-search echo-adobe-advertising-ai
node scripts/collect.ts echo-adobe-commerce-payments
node scripts/collect.ts echo-bagisto-merchant-releases
node scripts/collect.ts echo-shopware-merchant-ai
node scripts/collect.ts echo-vercel-shop-merchant-ai
node scripts/collect.ts echo-cn-mofcom-commerce echo-hk-postal-services
node scripts/collect.ts echo-hk-product-notices
node scripts/collect.ts echo-us-federal-register-commerce echo-uk-cma-retail echo-uk-cma-retailer-letters
```

检查「全部动态」、首页精选和日报时应分别核对。前台 /api/v1/items?mode=all 覆盖近期可浏览动态，/api/v1/items?mode=selected 只列近期精选。每日早上八点（北京时间）出报。新登记时读到的历史材料沿用原刊时间。分数和报道窗口都可能让某一期没有这些栏目的内容。

美国源使用已刊登文书的原刊日和机构摘要。英国源用新闻页面标示的首次发布时间，页面修订时间单独保存。来源只开放中文摘要和原文链接。英国材料的 OGL v3.0 署名在 /about。复核有效期至 2027 年 11 月 7 日 17:00（北京时间）。[美国国家档案馆说明](https://www.archives.gov/federal-register/faqs) · [GOV.UK 使用条款](https://www.gov.uk/help/terms-conditions) · [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
