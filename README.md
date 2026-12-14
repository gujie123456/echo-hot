# ECHO HOT

[English](README.en.md) · [部署](docs/deploy.md) · [信源](docs/sources.md) · [参与维护](CONTRIBUTING.md)

ECHO HOT 是一个可以自己部署的中文电商情报站。商家可以追踪平台规则、费用和活动变化，按日期查看经营提醒，也可以比较不同平台已经提供的 AI 功能。

## 第一次打开看什么

空库可以直接浏览 **67 份电商 AI 应用档案**。打开「电商 AI 应用」，按市场或经营环节筛选，再选两项对照。比如要核对商品刊登信息，可以查看哪些字段由平台生成、哪些要自己复查，并顺着原始链接核对当前条件。部分档案附复现实验和局限说明。

新闻区初始为空。自行登记可使用的信源后，系统会检查材料来源与日期，经过预筛、两轮评分、事实核对和去重，再把符合条件的内容送到精选、经营日历和刊物。日历保留公告日与生效日的区别。读者还可以通过 RSS、API 和 MCP 查阅允许发布的记录。

## 本机试用

需要 Node.js 24.22.1 或更新的 24.x，以及带 Compose 的 Docker。请在新目录执行，保管好初始化时显示的管理员密码。

```sh
git clone https://github.com/gujie123456/echo-hot.git
cd echo-hot
node scripts/init-env.ts
docker compose up -d --build
```

打开 [电商 AI 手册](http://localhost:3000/commerce-ai) 或 [首页](http://localhost:3000/)。首次启动会构建网页和初始化数据库。运行 `docker compose down` 可停止服务并保留数据。直接使用 Node.js 与 PostgreSQL 17 的步骤见[本机部署](docs/deploy.md#不用-docker)。

- 默认仅监听本机，示例配置关闭采集、模型调用与推送。查看手册无需模型密钥。
- 个人订阅与公开发布分开。仓库不附带订阅库、模型权重、历史抓取内容或运营账户。macOS 的额外入口见[本机读者站](docs/product/本机演示.md)。
- 接入前请分别确认自动采集、存储、模型处理和公开展示权限。请先阅读[信源登记说明](scripts/public-sources/README.md)，再设置密钥、预算和调用开关。对外提供服务前需按实际情况修改网站条款和隐私模板。

## 开发与测试

在 Git 副本中安装依赖。使用可新建数据库的 PostgreSQL 17 测试账户，安装对应版本的备份工具。测试会写入专用测试库，请勿使用业务库。以下示例使用本机默认用户。

```sh
npm ci
npm run typecheck
npm run build -w @aihot/web
npx playwright install chromium webkit
DATABASE_URL=postgres://127.0.0.1:5432/echo_hot_test npm test
npm run test:web
node --test "scripts/personal-reader/*.test.ts"
```

- [整体架构](docs/architecture.md)与[筛选规则](docs/selection.md)说明一条消息如何进入公开读者端。
- [电商手册](modules/commerce-desk/)包含应用档案、经营日历入口和信源适配。[信源权限](modules/source-permissions/)和[经营规则](modules/operating-policy/)负责许可与发布条件。
- [本机读者](modules/local-reader/)和[本机出刊](modules/local-publication/)提供独立的本机工作流。报告问题前请看[安全说明](SECURITY.md)。

## 来源与许可

ECHO HOT 在 [AIHOT](https://github.com/KKKKhazix/AIHOT) 的基础上开发，增加了面向电商的信源管理、规则日历、手册和本机阅读流程。保留上游包名与版权声明。本项目独立维护。

代码采用 [MIT 许可](LICENSE)。字体、第三方资料及品牌的使用范围见 [NOTICE](NOTICE) 和 [字体许可](assets/og-fonts/LICENSE)。代码许可不授予对第三方文章、图片、商标或网站内容的使用权。
