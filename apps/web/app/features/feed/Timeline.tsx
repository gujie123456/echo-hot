// The 精选 home's day-grouped feed: full-width cards on desktop, rows under grey day bars on phones.
// Keeps its place across back navigation and loads further pages. New heads only notify;
// readers apply them explicitly without losing their current reading anchor. The paged lists
// (DayList) share its day header and slot.
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { Collapse } from "../../components/ui/Presence";
import { ToggleChip } from "../../components/ui/Controls";
import type { TimelineCard, TimelineFilters, TimelineResponse } from "@aihot/contracts/site";
import { FeedItem } from "./FeedItem";
import { IconChevronDown } from "../../components/icons";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { EmptyState } from "../../components/ui/Page";
import { beijingDate, beijingWeekday, monthDay } from "@aihot/contracts/time";
import { byBeijingDay, weekdayShort } from "../../lib/format";
import { NoStorePage } from "../../lib/page-reuse";
import { isHydrated } from "../../lib/hydration";
import { markRead, markReadMany, undoReadMany, setUnreadOnly, useReadSet, useUnreadOnly } from "../../lib/local-state";
import { filterParams, listPath } from "../../lib/seo";
import { isReload, readSnapshot, restoreAnchor, saveSnapshot, useSaveOnLeave } from "../../lib/restore";

const AUTO_BATCHES = 3;

interface ListState {
  version: 2;
  cards: TimelineCard[];
  nextCursor: string | null;
  dayCounts: Record<string, number>;
  collapsed: string[];
  batches: number;
}

function fromResponse(r: TimelineResponse): ListState {
  return { version: 2, cards: r.cards, nextCursor: r.nextCursor, dayCounts: r.dayCounts, collapsed: [], batches: 1 };
}

/**
 * Sticky day header under the phone bar: a quiet row on desktop, a grey full-width bar on phones. `aside`
 * ends the row; on phones it sits beside the count unless `asideOnPhone` is false (a control: there the
 * whole bar is the fold button).
 */
export function DayHeader({ day, today, count, collapsed, onToggle, aside, asideOnPhone = true }: { day: string; today: string; count: number | null; collapsed?: boolean; onToggle?: () => void; aside?: React.ReactNode; asideOnPhone?: boolean }) {
  const preciseDay = day.length === 10;
  const date = preciseDay ? monthDay(day, today) : day || "来源未列日期";
  const weekday = preciseDay ? beijingWeekday(day) : "";
  const short = preciseDay ? weekdayShort(day) : "";
  const phoneRow = (
    <>
      <span className="text-[14px] font-bold text-ink">{day === today ? "今天" : date}</span>
      {day === today && <span className="text-[12.5px] text-ink-4">{date}</span>}
      <span className="text-[12.5px] text-ink-4">{short}</span>
      <span className="ml-auto flex items-center gap-1 text-[12.5px] text-ink-4">
        {asideOnPhone && aside}
        {count !== null && (
          <span>
            <span className="num">{count}</span> 条
          </span>
        )}
        {onToggle && <IconChevronDown size={15} className={`transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`} />}
      </span>
    </>
  );
  return (
    <div className="bleed sticky top-[var(--bar-h)] z-20 bg-daybar lg:mx-0 lg:bg-bg lg:px-0">
      {/* Phones: a full-width day bar; on the timeline the whole bar folds the day. */}
      {onToggle ? (
        <button type="button" onClick={onToggle} aria-expanded={!collapsed} aria-label={`${collapsed ? "展开" : "收起"}${date}`} className="flex h-11 w-full items-center gap-2 text-left lg:hidden">
          {phoneRow}
        </button>
      ) : (
        <div className="flex h-9 items-center gap-2 lg:hidden">{phoneRow}</div>
      )}
      {/* Desktop: date text shares the page's left edge, regardless of how many digits it has. */}
      <div className="hidden h-11 items-center gap-3 lg:flex">
        {onToggle ? (
          <button type="button" onClick={onToggle} aria-expanded={!collapsed} className="whitespace-nowrap text-left text-[18px] font-semibold leading-6 text-ink">
            {date}
          </button>
        ) : (
          <time dateTime={day} className="whitespace-nowrap text-[18px] font-semibold leading-6 text-ink">{date}</time>
        )}
        {onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-label={collapsed ? `展开${date}` : `收起${date}`}
            className="grid size-6 place-items-center justify-self-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
          >
            <IconChevronDown size={14} className={`transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`} />
          </button>
        ) : null}
        <span className="text-[13px] text-ink-4">
          {weekday}
          {count !== null && (
            <>
              {" · "}
              <span className="num">{count}</span> 条
            </>
          )}
        </span>
        {aside && <span className="ml-auto text-[12px] text-ink-4">{aside}</span>}
      </div>
    </div>
  );
}

export function TimelineSlot({ children, fresh = false, delay = 0, dataKey }: { children: React.ReactNode; fresh?: boolean; delay?: number; dataKey?: string }) {
  return (
    <li
      data-card-key={dataKey}
      className={`group/slot bleed touch:has-[a:active]:bg-bg-sunk/70 lg:mx-0 lg:px-0 lg:touch:has-[a:active]:bg-transparent ${fresh ? "animate-fade-up" : ""}`}
      style={fresh ? { animationDelay: `${delay}ms` } : undefined}
    >
      <div className="border-b border-line-soft py-3.5 group-last/slot:border-b-0 lg:border-0 lg:py-1.5">
        {children}
      </div>
    </li>
  );
}

export function Timeline({ initial, filters, publishedNewsOnly = false }: { initial: TimelineResponse; filters: TimelineFilters; publishedNewsOnly?: boolean }) {
  const noStore = useContext(NoStorePage);
  const location = useLocation();
  const navigation = useNavigation();
  const readSet = useReadSet();
  const unreadOnly = useUnreadOnly();
  const historyKey = location.key;

  // Back navigation (client side): restore synchronously from the snapshot. A full reload restores
  // after hydration so the first client render matches the server HTML.
  const [state, setState] = useState<ListState>(() => {
    if (isHydrated()) {
      const snap = readSnapshot<ListState | null>(historyKey);
      if (!noStore && snap?.data?.version === 2 && snap.data.cards.length > 0) return snap.data;
    }
    return fromResponse(initial);
  });
  const restoredRef = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [freshKeys, setFreshKeys] = useState<Set<string>>(() => new Set());
  const [pendingHead, setPendingHead] = useState<TimelineResponse | null>(null);
  const [undo, setUndo] = useState<{ ids: string[]; label: string } | null>(null);
  const [readNotice, setReadNotice] = useState<string | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Filters (i.e. the loader data) changed. A page still loading for the old filters is cancelled, and a
  // response that arrives anyway is dropped (it belongs to another list and cursor). Back or forward to a
  // filter already visited restores what that history entry had loaded and folded; a new one starts over.
  const filterKey = listPath("/api/site/timeline", filterParams(filters));
  const lastFilterKey = useRef(filterKey);
  // Read-only GET, with the same filters and no cursor. No reader action invokes a model.
  useEffect(() => {
    let request: AbortController | null = null;
    const check = async () => {
      if (document.visibilityState !== "visible" || request) return;
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch(filterKey, { signal: controller.signal });
        if (!response.ok) return;
        const head = await response.json() as TimelineResponse;
        if (controller.signal.aborted || lastFilterKey.current !== filterKey) return;
        const known = new Set(stateRef.current.cards.map((c) => c.key));
        setPendingHead(head.cards.some((c) => !known.has(c.key)) ? head : null);
      } catch { /* A polling failure never replaces the readable list or its paging error. */ }
      finally { if (request === controller) request = null; }
    };
    setPendingHead(null);
    const timer = window.setInterval(() => void check(), 60_000);
    const visible = () => void check();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => {
      window.clearInterval(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
    };
  }, [filterKey]);
  const applyHead = () => {
    if (!pendingHead) return;
    saveSnapshot(historyKey, noStore ? null : stateRef.current);
    const snapshot = readSnapshot<ListState | null>(historyKey);
    pageRequest.current?.abort();
    pageRequest.current = null;
    setLoadingMore(false);
    setLoadError(false);
    const headKeys = new Set(pendingHead.cards.map((c) => c.key));
    setFreshKeys(new Set(pendingHead.cards.filter((c) => !stateRef.current.cards.some((old) => old.key === c.key)).map((c) => c.key)));
    setState((prev) => noStore
      ? { ...fromResponse(pendingHead), collapsed: prev.collapsed }
      : { ...prev, cards: [...pendingHead.cards, ...prev.cards.filter((c) => !headKeys.has(c.key))], nextCursor: prev.cards.length ? prev.nextCursor : pendingHead.nextCursor, dayCounts: { ...prev.dayCounts, ...pendingHead.dayCounts } });
    setPendingHead(null);
    if (snapshot) restoreAnchor(snapshot.anchor, snapshot.scrollY);
  };
  const done = (card: TimelineCard) => {
    const added = markReadMany([card.item.id, ...(card.group?.memberIds ?? [])]);
    if (added.length) {
      setUndo({ ids: added, label: card.group?.memberIds?.length ? "已标记整组为已读" : "已标记此条为已读" });
      setReadNotice(null);
    } else {
      setUndo(null);
      setReadNotice("没有更改已读状态；可能已读、已达存储上限或浏览器存储不可用。");
    }
  };
  const pageRequest = useRef<AbortController | null>(null);
  useEffect(() => () => pageRequest.current?.abort(), []);
  useLayoutEffect(() => {
    if (lastFilterKey.current !== filterKey) {
      lastFilterKey.current = filterKey;
      pageRequest.current?.abort();
      pageRequest.current = null;
      setLoadingMore(false);
      setLoadError(false);
      const snap = readSnapshot<ListState | null>(historyKey);
      if (!noStore && snap?.data?.version === 2 && snap.data.cards.length > 0) {
        setState(snap.data);
        restoreAnchor(snap.anchor, snap.scrollY);
      } else {
        setState(fromResponse(initial));
      }
    }
  }, [filterKey, initial, historyKey, noStore]);

  // The same list with new data (the tab tapped again at the top, or the brand tapped): start over from
  // the fresh head. A change of filters is handled above.
  const lastData = useRef({ initial, filterKey });
  useLayoutEffect(() => {
    const prev = lastData.current;
    lastData.current = { initial, filterKey };
    if (prev.initial === initial || prev.filterKey !== filterKey) return;
    pageRequest.current?.abort();
    pageRequest.current = null;
    setLoadingMore(false);
    setLoadError(false);
    setState(fromResponse(initial));
  }, [initial, filterKey]);

  useLayoutEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const snap = readSnapshot<ListState | null>(historyKey);
    if (noStore) {
      if (snap && !isReload()) requestAnimationFrame(() => restoreAnchor(snap.anchor, snap.scrollY));
      return;
    }
    if (!isHydrated()) {
      // A full load keeps the server's fresh list when the reader reloaded; after a back/forward
      // that reloaded the document, it restores the saved list and position.
      if (snap?.data?.version === 2 && snap.data.cards.length > 0 && !isReload()) {
        setState(snap.data);
        requestAnimationFrame(() => restoreAnchor(snap.anchor, snap.scrollY));
      }
      return;
    }
    if (snap?.data?.version === 2 && snap.data.cards.length > 0) restoreAnchor(snap.anchor, snap.scrollY);
  }, [historyKey, noStore]);

  // Save the snapshot whenever we leave this history entry.
  useEffect(() => {
    if (navigation.state === "loading" && navigation.location && navigation.location.key !== historyKey) {
      saveSnapshot(historyKey, noStore ? null : stateRef.current);
    }
  }, [navigation.state, navigation.location, historyKey, noStore]);
  useSaveOnLeave(historyKey, () => noStore ? null : stateRef.current);

  const loadMore = useCallback(async () => {
    const s = stateRef.current;
    if (!s.nextCursor || pageRequest.current) return;
    const key = listPath("/api/site/timeline", filterParams(filters));
    const controller = new AbortController();
    pageRequest.current = controller;
    const current = () => lastFilterKey.current === key && !controller.signal.aborted;
    setLoadingMore(true);
    setLoadError(false);
    try {
      const res = await fetch(listPath("/api/site/timeline", { ...filterParams(filters), cursor: s.nextCursor }), { signal: controller.signal });
      if (res.status === 400) {
        // Cursor no longer fits: start over from the head.
        const head = await fetch(key, { signal: controller.signal });
        if (!head.ok) throw new Error(String(head.status));
        if (current()) setState(fromResponse((await head.json()) as TimelineResponse));
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const page = (await res.json()) as TimelineResponse;
      if (!current()) return;
      setState((prev) => {
        const seen = new Set(prev.cards.map((c) => c.key));
        const added = page.cards.filter((c) => !seen.has(c.key));
        setFreshKeys(new Set(added.map((c) => c.key)));
        return {
          ...prev,
          cards: [...prev.cards, ...added],
          nextCursor: page.nextCursor,
          dayCounts: { ...prev.dayCounts, ...page.dayCounts },
          batches: prev.batches + 1,
        };
      });
    } catch {
      if (current()) setLoadError(true);
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }, [filters]);

  // Auto-load a few batches when the sentinel nears the viewport, then hand over to a button.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !state.nextCursor || state.batches >= AUTO_BATCHES) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void loadMore();
    }, { rootMargin: "900px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [state.nextCursor, state.batches, loadMore]);

  const today = beijingDate(Date.now());
  // 只看未读 hides cards read in this browser: an ordinary card by its own id, a reading group by any
  // of its selected reports, so a read representative does not hide the unread reports behind it.
  // A group kept that way is not drawn as read; its expansion marks which reports are unread.
  const unreadVisible = useCallback(
    (card: TimelineCard) => !readSet.has(card.item.id) || (card.group?.memberIds?.some((id) => !readSet.has(id)) ?? false),
    [readSet],
  );
  const days = useMemo(
    () => byBeijingDay(unreadOnly ? state.cards.filter(unreadVisible) : state.cards, (c) => c.anchorAt, (c) => c.item.readerDay),
    [state.cards, unreadOnly, unreadVisible],
  );

  const visibleCount = useMemo(() => days.reduce((n, d) => n + d.entries.length, 0), [days]);
  // With the filter on, a page whose cards are all read would show nothing: keep paging until
  // something is visible. It stops at the list's own automatic bound and leaves the rest to the
  // button, so loading keeps a clear edge and a manual way to continue.
  useEffect(() => {
    if (!unreadOnly || visibleCount > 0 || loadingMore || loadError) return;
    if (!state.nextCursor || state.batches >= AUTO_BATCHES) return;
    void loadMore();
  }, [unreadOnly, visibleCount, loadingMore, loadError, state.nextCursor, state.batches, loadMore]);

  const toggleDay = (day: string) =>
    setState((s) => ({ ...s, collapsed: s.collapsed.includes(day) ? s.collapsed.filter((d) => d !== day) : [...s.collapsed, day] }));

  let order = 0;
  const unreadToggle = (
    <ToggleChip on={unreadOnly} onToggle={() => setUnreadOnly(!unreadOnly)}>
      只看未读
    </ToggleChip>
  );
  return (
    <div className="relative">
      {pendingHead && <div className="sticky top-3 z-30 h-0"><div role="status" className="absolute inset-x-0 top-0 flex items-center justify-between gap-3 rounded-control border border-accent/25 bg-surface px-3 py-2 text-[13px] text-ink-2 shadow-sm"><span>有新内容，当前阅读位置保持不变</span><button type="button" onClick={applyHead} className="shrink-0 rounded-full px-3 py-2 font-semibold text-accent hover:bg-accent-soft">查看新内容</button></div></div>}
      {(undo || readNotice) && <div role="status" className="fixed bottom-24 left-1/2 z-40 flex max-w-[calc(100%-28px)] -translate-x-1/2 items-center gap-3 rounded-control border border-line bg-surface px-4 py-2.5 text-[13px] text-ink shadow-md"><span>{readNotice ?? undo?.label}</span>{undo && <button type="button" className="shrink-0 px-2 py-1 font-semibold text-accent" onClick={() => { if (undoReadMany(undo.ids)) { setUndo(null); setReadNotice("已撤销本次已读标记"); } else setReadNotice("撤销未保存，请检查浏览器存储"); }}>撤销</button>}<button type="button" aria-label="关闭已读提示" onClick={() => { setUndo(null); setReadNotice(null); }} className="shrink-0 px-2 py-1 text-ink-3">关闭</button></div>}
      {/* Desktop puts it on the first date row; phones, and a list the filter left empty, keep its own row. */}
      <div className={`mb-2 flex justify-end ${days.length ? "lg:hidden" : ""}`}>{unreadToggle}</div>

      {days.length === 0 && !loadingMore && (
        <div className="lg:card">
          {publishedNewsOnly && !state.cards.length ? (
            <EmptyState title={initial.coverage?.pending ? "本轮资讯筛选尚未完成" : "暂无符合条件的电商资讯"}>
              {initial.coverage?.pending ? "完成核对的内容会显示在这里，已发布日报可继续查阅。" : "已有明确进展、并通过筛选的报道会显示在这里。"}
            </EmptyState>
          ) : unreadOnly ? (
            state.nextCursor ? (
              <EmptyState title="这批精选都读过了">点下方的按钮，继续找更早的未读精选。</EmptyState>
            ) : (
              <EmptyState title="没有未读的精选内容">关掉「只看未读」可以看到全部内容。</EmptyState>
            )
          ) : (
            <EmptyState title="这个筛选下还没有精选内容">换个类别看看，或者去全部动态里找找。</EmptyState>
          )}
        </div>
      )}

      {days.map(({ day, entries: cards }, dayIndex) => {
        const collapsed = state.collapsed.includes(day);
        // The server counts whole days; with the filter on, only the visible cards count.
        const count = unreadOnly ? cards.length : (state.dayCounts[day] ?? cards.length);
        return (
          <section key={day} aria-label={day} className="lg:mb-1">
            <DayHeader day={day} today={today} count={count} collapsed={collapsed} onToggle={() => toggleDay(day)} aside={dayIndex === 0 ? unreadToggle : undefined} asideOnPhone={false} />
            <Collapse open={!collapsed}>
                <ol className="lg:pt-1">
                  {cards.map((c) => {
                    const fresh = freshKeys.has(c.key);
                    const delay = fresh ? Math.min(order++, 10) * 40 : 0;
                    return (
                      <TimelineSlot key={c.key} dataKey={c.key} fresh={fresh} delay={delay}>
                        <FeedItem editorial item={c.item} group={c.group} filters={filters} read={readSet.has(c.item.id) && (c.group?.memberIds ?? []).every((id) => readSet.has(id))} onOpen={markRead} onDone={() => done(c)} at={c.anchorAt} />
                      </TimelineSlot>
                    );
                  })}
                </ol>
            </Collapse>
          </section>
        );
      })}

      <div ref={sentinel} aria-hidden="true" />
      <FeedEnd loading={loadingMore} error={loadError} hasMore={!!state.nextCursor} manual={state.batches >= AUTO_BATCHES} empty={visibleCount === 0} onMore={loadMore} />
    </div>
  );
}

/** The foot of a paged list: loading, retry, "加载更多" after a few automatic pages, or the end. */
function FeedEnd({ loading, error, hasMore, manual, empty, onMore }: { loading: boolean; error: boolean; hasMore: boolean; manual: boolean; empty: boolean; onMore: () => void }) {
  return (
    <div className="flex justify-center py-6">
      {loading ? (
        <span className="inline-flex items-center gap-2 text-[12.5px] text-ink-4">
          <RingMark className="size-4 text-accent" spinning /> 正在加载
        </span>
      ) : error ? (
        <button type="button" onClick={onMore} className="h-9 rounded-full border border-hot/30 px-4 text-[13px] text-hot hover:bg-hot-soft">
          加载失败，点此重试
        </button>
      ) : hasMore ? (
        manual && (
          <button type="button" onClick={onMore} className="h-9 rounded-full border border-line-strong bg-surface px-5 text-[13px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink">
            加载更多
          </button>
        )
      ) : (
        !empty && <span className="text-[12px] text-ink-4">已经到底了</span>
      )}
    </div>
  );
}
