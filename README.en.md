# ECHO HOT

[简体中文](README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

ECHO HOT is a self-hosted, Chinese-language intelligence site for e-commerce teams. It tracks platform policies, fees, campaigns and effective dates. Its built-in guide lets merchants compare 67 AI use cases by market and workflow, with original sources and limitations.

## Try the guide

Use Node.js 24.22.1 or a newer 24.x release and Docker with Compose. Run these commands in a fresh checkout. Save the administrator password printed by the setup script.

```sh
git clone https://github.com/gujie123456/echo-hot.git
cd echo-hot
node scripts/init-env.ts
docker compose up -d --build
```

Open the [guide](http://localhost:3000/commerce-ai) and compare two entries. Run `docker compose down` to stop the site and retain its data. [Native setup](docs/deploy.md#不用-docker) uses Node.js and PostgreSQL 17.

The default web port binds to loopback. A new installation has no news feeds. Collection, model calls and notifications start disabled. The guide works without API keys. Check each publisher's terms for automated access, retention, model processing and redistribution before enabling [sources](scripts/public-sources/README.md). The separate personal reader keeps private subscriptions out of public feeds. No subscription archive, runtime database or model weights are bundled.

## How it works

A candidate passes a relevance filter, two scoring rounds, evidence checks and event deduplication. Publication permissions apply to the website, feeds, API and MCP. Announcements and effective dates are tracked separately. Explore [the commerce desk](modules/commerce-desk/), [permissions](modules/source-permissions/) and [publication logic](packages/backend/src/publication/).

ECHO HOT is an independently maintained derivative of [AIHOT](https://github.com/KKKKhazix/AIHOT). The source code is available under the [MIT License](LICENSE). See [NOTICE](NOTICE) for trademarks, fonts and third-party terms. The code license grants no rights to third-party content.
