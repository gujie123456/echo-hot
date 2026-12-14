import type { WebModule } from "@aihot/web/modules";
import { IconClock, IconSparkles } from "../../apps/web/app/components/icons";

const applications = { to: "/commerce-ai", label: "电商 AI 应用", icon: IconSparkles };

const calendar = { to: "/calendar", label: "经营日历", icon: IconClock };

export default {
  name: "commerce-desk",
  agent: async () => ({ default: { rssFeeds: [
    { name: "电商 AI 实测", path: "/feed/commerce-trials.xml", desc: "按实验完成时间订阅本站的比较结果、适用范围和复现方法。" },
  ] } }),
  sidebar: { section: "经营工具", items: [applications, calendar] },
  tabs: [{ ...applications, key: "commerce-ai", label: "电商 AI" }],
  tools: [{ ...applications, icon: <IconSparkles size={20} /> }, { ...calendar, icon: <IconClock size={20} /> }],
} satisfies WebModule;
