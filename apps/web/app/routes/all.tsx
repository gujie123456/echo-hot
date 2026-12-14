import { platformOriginalsPath } from "../lib/local-reader";
import type { EditionSearch } from "../../../../modules/local-reader/reports";
import { EditionMatches } from "../features/report/EditionMatches";
import { useEffect } from "react";
import { Link, redirect, useLoaderData, useNavigation, useSearchParams } from "react-router";
import type { Route } from "./+types/all";
import type { PoolResponse } from "@aihot/contracts/site";
import { isChannelKey } from "@aihot/contracts/taxonomy";
import { SITE, subjectAfter } from "@aihot/site";
import { beijingTime } from "@aihot/contracts/time";
import { apiGet, cachedPage, loadOr404 } from "../lib/api.server";
import { localReaderApiPath } from "../lib/personal-reader.server";
import { relatedLibrary } from "../lib/commerce-library.server";
import { matchApplications, RelatedApplications } from "../features/commerce/related-apps";
import { pageReuse } from "../lib/page-reuse";
import { filterParams, hasFeedFilters, itemListLd, listPath, pageMeta, readFilters } from "../lib/seo";
import { ActiveFilters, CategoryTabs, FeedBar, SearchField } from "../features/feed/Filters";
import { PillTabs } from "../components/ui/Tabs";
import { DayList, Pagination } from "../features/feed/DayList";
import { EmptyState } from "../components/ui/Page";
import { IconSearch } from "../components/icons";
import { PhoneBar } from "../components/shell/PhoneBar";
import { isPhone, type Screen } from "../components/shell/screens";
import { openSearch } from "../features/search/SearchOverlay";
import { addRecentSearch } from "../lib/local-state";

export const handle: Screen = { tab: "featured", name: "全部" };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const ALL_TITLE = subjectAfter("全部", "动态");

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim().slice(0, 200) || null;
  const tab = url.searchParams.get("tab") === "relevance" ? "relevance" : null;
  // Older deep-paging parameters (deep, anchorAt) still open a normal page.
  const page = Math.min(Math.max(Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1), 50);
  const localReader = !!localReaderApiPath("/api/site/pool");
  const nativeFilters = filterParams(readFilters(url.searchParams));
  const sourceChannel = url.searchParams.get("channel");
  const localFilters = localReader ? {
    source: url.searchParams.get("source"), status: url.searchParams.get("status"), sort: url.searchParams.get("sort"),
    column: sourceChannel && !isChannelKey(sourceChannel) ? sourceChannel : null,
  } : {};
  const includeGuides = q && page === 1 && !hasFeedFilters(readFilters(url.searchParams)) && !Object.values(localFilters).some(Boolean);
  const [data, library, archive] = await Promise.all([loadOr404<PoolResponse>(
    listPath("/api/site/pool", { ...nativeFilters, ...localFilters, q, tab, page: page > 1 ? page : null }),
    // The busy page keeps the search, so it can be tried again as it was.
    { signal: request.signal, busyRedirect: `/all/search-busy${url.search}` },
  ), includeGuides ? relatedLibrary(request.signal) : [],
    includeGuides && localReader ? apiGet<EditionSearch>(listPath("/api/site/reports/daily/search", {q, omitRecent: "1"}), {signal:request.signal})
      .catch(error => { if (request.signal.aborted) throw error; return null; }) : null]);
  // Past the last page of what there is: the last page, with the same search and filters.
  if (data.total > 0 && data.page > data.pageCount) throw redirect(pageHref(url.searchParams, data.pageCount));
  const matches = q ? matchApplications(library,q) : [];
  return cachedPage(request.signal, 60, { data, localReader, archive, archiveFailed: !!includeGuides && localReader && !archive, related: matches.slice(0,4), relatedCount: matches.length });
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (loaderData?.localReader) return [{ title: `${ALL_TITLE} · ${SITE.name}` }, { name: "robots", content: "noindex, nofollow" }];
  const f = loaderData?.data.filters;
  const q = f?.q;
  const page = loaderData?.data.page ?? 1;
  const path = listPath("/all", { ...(f && filterParams(f)), q, tab: q && f?.tab === "relevance" ? "relevance" : null, page: page > 1 ? page : null });
  const title = `${q ? `搜索：${q}` : ALL_TITLE}${page > 1 ? ` · 第 ${page} 页` : ""}`;
  const noindex = !!q || hasFeedFilters(f);
  return pageMeta({
    title,
    description: `${SITE.name} 收录的${subjectAfter("全部", "相关动态")}，可按频道、类别与标签筛选，支持中英文搜索。`,
    path,
    noindex,
    jsonLd: noindex ? undefined : itemListLd(path, title, loaderData?.data.items.map((i) => i.title) ?? []),
  });
}

function pageHref(params: URLSearchParams, page: number) {
  const sp = new URLSearchParams(params);
  sp.delete("deep");
  sp.delete("anchorAt");
  sp.delete("search");
  if (page <= 1) sp.delete("page");
  else sp.set("page", String(page));
  const s = sp.toString();
  return s ? `/all?${s}` : "/all";
}

export default function AllPage() {
  const { data, localReader, archive, archiveFailed, related, relatedCount } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const f = data.filters;
  const busy = navigation.state === "loading" && navigation.location?.pathname === "/all";
  const { channel, category } = filterParams(f);
  const keep = { channel, category };
  const searchTabHref = (tab: "time" | "relevance") => {
    const sp = new URLSearchParams(params);
    sp.delete("page");
    if (tab === "relevance") sp.set("tab", "relevance");
    else sp.delete("tab");
    return `/all?${sp}`;
  };
  const source = localReader ? params.get("source") : null;
  const title = f.q ? `搜索“${f.q}”` : f.tag ? `#${f.tag}` : source || null;
  const updated = beijingTime(data.freshness);
  const sourceChannel = params.get("channel");
  const subscriptionFilter = localReader && (params.get("source") || params.get("status") || params.get("sort") ||
    (sourceChannel && !isChannelKey(sourceChannel)));
  // Searches are remembered in this browser for the phone search (listed in the privacy notice).
  useEffect(() => {
    if (f.q) addRecentSearch(f.q);
  }, [f.q]);
  // Older phone links (/all?search=1) opened the search field; they open the search now.
  useEffect(() => {
    if (params.get("search") === "1" && isPhone()) openSearch(f.q ?? "");
  }, []);

  return (
    <div className="pb-6">
      {/* Phones: the feed bar, or for a search the query (tap to change it) and back to 全部. */}
      {f.q ? (
        <PhoneBar
          back={{ to: "/all", label: "全部" }}
          center={
            <button type="button" onClick={(event) => openSearch(f.q ?? "", event.currentTarget)} className="flex h-11 min-w-0 max-w-full items-center gap-2 rounded-full bg-well px-3.5 text-[15px] text-ink ring-1 ring-inset ring-line-soft">
              <IconSearch size={16} className="shrink-0 text-ink-4" />
              <span className="truncate">{f.q}</span>
            </button>
          }
        />
      ) : (
        <FeedBar base="/all" category={f.category} channel={f.channel} />
      )}
      <ActiveFilters base="/all" category={f.category} channel={f.channel} tag={f.tag} />

      {/* Desktop, as on 精选: the title, then one filter row with the search field aligned on the right. */}
      <div className="hidden lg:block">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{title ?? ALL_TITLE}</h1>
        <div className="mb-5 mt-4 flex items-center justify-between gap-4">
          <CategoryTabs base="/all" category={f.category} channel={f.channel} layoutId="all-cat-desk" className="min-w-0" />
          <SearchField defaultValue={f.q ?? ""} keep={keep} />
        </div>
      </div>

      {localReader && !f.q && <p className="mb-2 text-[12px] text-ink-4">{source && <span className="mr-2 lg:hidden">{source}</span>}共 <span className="num">{data.total}</span> 条近期精选 · <Link to="/daily/archive" className="text-accent hover:underline">查往期日报</Link>
        {subscriptionFilter && <Link to="/all" className="ml-2 text-accent hover:underline">清除筛选</Link>}
      </p>}
      {f.q && (
        <div className="mb-3 mt-1 flex flex-wrap items-center justify-between gap-2 lg:mt-0">
          <PillTabs
            size="xs"
            layoutId="all-search-sort"
            label="搜索排序"
            active={f.tab}
            items={(["time", "relevance"] as const).map((t) => ({ key: t, label: t === "time" ? "按时间（搜标题和摘要）" : localReader ? "按相关度" : "按相关度（含正文）", to: searchTabHref(t) }))}
          />
          <span className="text-[12px] text-ink-4">
            {archive || relatedCount ? "近期资讯 " : "找到 "}<span className="num">{data.total >= 2000 ? "2000+" : data.total}</span> 条{archive && ` · 往期日报 ${archive.total} 条`}{relatedCount > 0 && ` · AI 实践 ${relatedCount} 份`} · 更新于 <span className="num">{updated}</span>
          </span>
        </div>
      )}
      {localReader && f.q && <p className="mb-4 text-sm leading-relaxed text-ink-3">
        亿邦原文库还保留历史和未入选报道。 <Link to={"/retail-desks?" + new URLSearchParams({q: f.q})} className="text-accent hover:underline">去亿邦原文库搜“{f.q}” →</Link> <Link to={platformOriginalsPath("", "all", f.q)} className="ml-2 text-accent hover:underline">查平台官方原文 →</Link>
      </p>}

      <div className={`transition-opacity duration-200 ${busy ? "opacity-50" : ""}`}>
        {data.items.length === 0 && (archive?.total || relatedCount) ? null : data.items.length === 0 ? (
          <div className="mt-2 lg:card">
            <EmptyState
              title={localReader ? "暂无符合条件的已发布资讯" : "没有找到相关内容"}
              action={
                !localReader && f.q && f.tab === "time" ? (
                  <Link to={searchTabHref("relevance")} className="text-[13px] font-medium text-accent hover:underline">
                    试试“按相关度”，连正文一起搜
                  </Link>
                ) : undefined
              }
            >
              {f.q ? "换个说法，或者去掉筛选再试。" : "这个筛选下暂时没有内容。"}
            </EmptyState>
          </div>
        ) : (
          <DayList items={data.items} todayCount={f.q ? null : data.todayCount} />
        )}
      </div>
      {archiveFailed && <p className="my-3 text-sm text-ink-3">往期日报暂时无法读取。</p>}
      {archive && archive.total > 0 && <EditionMatches result={archive} preview />}
      <RelatedApplications items={related} query={f.q} total={relatedCount}/>
      <Pagination page={data.page} pageCount={data.pageCount} href={(p) => pageHref(params, p)} />
      {data.page >= 50 && <p className="mt-4 text-center text-[12px] text-ink-4">最多提供 50 页，更早的内容请使用搜索或主题页。</p>}
    </div>
  );
}
