"""Browser controls for the private, fixed-origin reader. No requests are made."""

from base64 import b64encode
from hashlib import sha256


SCRIPT = """
(() => {
  "use strict";
  const board = document.getElementById("business-signals");
  const entry = document.getElementById("feedback-entry");
  if (location.origin !== board.dataset.readerOrigin) {
    entry.hidden = false;
    const localLink = entry.querySelector("a");
    if (localLink && location.hostname !== "127.0.0.1") localLink.hidden = true;
    return;
  }
  const prefix = "echo-hot:signal-feedback:v1:";
  const choices = ["有用", "无关", "继续关注"];
  const cards = new Map(Array.from(board.querySelectorAll("article[data-signal-id]"),
    card => [card.dataset.signalId, card]));
  const saved = document.getElementById("saved-feedback");
  const savedNav = document.getElementById("saved-nav");
  const status = document.getElementById("feedback-status");
  const list = saved.querySelector("ul");
  const empty = saved.querySelector("[data-empty]");
  const records = new Map();

  function safeWebUrl(text) {
    try {
      const url = new URL(text);
      return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
    } catch {
      return null;
    }
  }

  function getRecord(id) {
    const raw = localStorage.getItem(prefix + id);
    if (raw === null) return null;
    let item;
    try {
      item = JSON.parse(raw);
    } catch {
      return null;
    }
    return item && choices.includes(item.choice) && typeof item.evidence === "string" ? item : null;
  }

  function updateCard(card, item) {
    for (const button of card.querySelectorAll("button[data-choice]")) {
      button.setAttribute("aria-pressed", String(button.dataset.choice === item?.choice));
    }
    card.querySelector("[data-clear]").hidden = !item;
  }

  function updateList() {
    list.replaceChildren();
    const entries = Array.from(records).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    for (const [id, item] of entries) {
      const li = document.createElement("li");
      const label = document.createElement("b");
      label.textContent = item.choice + " · ";
      li.append(label, document.createTextNode(item.evidence));
      const meta = document.createElement("small");
      meta.textContent = [item.platform, item.source, item.published, cards.has(id) ? "" : "已离开本期线索"].filter(Boolean).join(" · ");
      const url = safeWebUrl(item.url);
      if (url) {
        const link = document.createElement("a");
        link.href = url;
        link.rel = "noreferrer";
        link.textContent = "原文";
        meta.append(" · ", link);
      }
      const clear = document.createElement("button");
      clear.type = "button";
      clear.dataset.clear = id;
      clear.className = "clear-saved";
      clear.textContent = "撤销标记";
      li.append(meta, clear);
      list.append(li);
    }
    empty.hidden = records.size > 0;
    saved.querySelector("[data-count]").textContent = String(records.size);
  }

  function loadFeedback() {
    records.clear();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const id = key.slice(prefix.length);
        if (!/^[0-9a-f]{32}$/.test(id)) continue;
        const record = getRecord(id);
        if (record) records.set(id, record);
      }
    } catch {
      status.textContent = "此浏览器未开放本地存储，无法读取或保存标记。";
      for (const card of cards.values()) card.querySelector("[data-feedback]").hidden = true;
      saved.hidden = savedNav.hidden = true;
      return;
    }
    for (const [id, card] of cards) {
      card.querySelector("[data-feedback]").hidden = false;
      updateCard(card, records.get(id));
    }
    saved.hidden = savedNav.hidden = false;
    updateList();
  }

  let followFromSignal;
  function onAction(event) {
    const jump = event.target.closest("a[data-question-link]");
    if (jump) {
      const question = document.getElementById(jump.hash.slice(1));
      if (question) question.open = true;
      return;
    }
    const button = event.target.closest("button[data-clear],button[data-choice]");
    if (!button) return;
    const card = button.closest("article[data-signal-id]");
    const id = card?.dataset.signalId || button.dataset.clear;
    if (!/^[0-9a-f]{32}$/.test(id)) return;
    const choice = button.dataset.choice;
    try {
      if (choice && choices.includes(choice) && card) {
        const citation = card.querySelector("[data-citation]");
        const record = {choice, updatedAt: Date.now(), evidence: card.querySelector("h3").textContent,
          platform: card.querySelector("[data-platform]").textContent, source: citation?.querySelector("[data-source]")?.textContent,
          published: citation?.querySelector("time")?.textContent, url: citation?.querySelector("a")?.href};
        localStorage.setItem(prefix + id, JSON.stringify(record));
        records.set(id, record);
      } else if (button.hasAttribute("data-clear")) {
        localStorage.removeItem(prefix + id);
        records.delete(id);
      } else return;
    } catch {
      const error = "保存失败，请检查浏览器存储空间或设置。";
      (card?.querySelector("[role=status]") || status).textContent = error;
      return;
    }
    let outcome = choice ? "已保存" : "已撤销";
    if (choice === "继续关注" && card?.dataset.question && followFromSignal) {
      try {
        followFromSignal(card.dataset.question);
        outcome = "已标记线索并关注对应问题";
      } catch {
        outcome = "线索已标记，经营问题关注失败。可再次点击继续关注。";
      }
    }
    (card?.querySelector("[role=status]") || status).textContent = outcome;
    if (cards.has(id)) updateCard(cards.get(id), records.get(id));
    updateList();
  }
  board.addEventListener("click", onAction);
  saved.addEventListener("click", onAction);
  savedNav.addEventListener("click", () => { saved.querySelector("details").open = true; });
  window.addEventListener("storage", event => {
    if (event.key === null || event.key.startsWith(prefix)) loadFeedback();
  });
  const topics = document.getElementById("tracked-questions");
  if (topics) {
    const topicPrefix = "echo-hot:follow-question:v1:";
    const refreshTopic = (card) => {
      const actions = card.querySelector("[data-topic-actions]");
      const label = card.querySelector("[data-follow-label]");
      const count = Number(card.dataset.count);
      try {
        const raw = localStorage.getItem(topicPrefix + card.dataset.topic);
        const mark = raw === null ? null : JSON.parse(raw);
        const active = Number.isInteger(mark?.from) && Number.isInteger(mark?.seen)
          && mark.from >= 0 && mark.seen >= mark.from;
        const unread = active ? Math.max(0, count - mark.seen) : 0;
        actions.hidden = false;
        const follow = actions.querySelector("[data-follow]");
        follow.textContent = active ? "取消关注" : "关注这个问题";
        follow.setAttribute("aria-pressed", String(active));
        actions.querySelector("[data-seen]").hidden = !unread;
        label.textContent = active ? "已关注 · " + Math.max(0, count - mark.from) + " 次更新" +
          (unread ? " · " + unread + " 次未读" : "") : "";
        for (const row of card.querySelectorAll("[data-revision]")) {
          row.querySelector("[data-unread]").hidden = !active || Number(row.dataset.revision) <= mark.seen;
        }
        if (unread) {
          card.open = true;
          card.querySelector("[data-topic-history]").open = true;
        }
        return active ? mark : null;
      } catch {
        actions.hidden = true;
        label.textContent = "本机关注记录无法读取";
        return null;
      }
    };
    const topicCards = Array.from(topics.querySelectorAll("[data-topic]"));
    topicCards.forEach(refreshTopic);
    followFromSignal = id => {
      const card = topicCards.find(item => item.dataset.topic === id);
      if (!card) throw Error("Unknown question");
      if (refreshTopic(card)) return;
      if (card.querySelector("[data-topic-actions]").hidden) throw Error("Storage unavailable");
      const count = Number(card.dataset.count);
      localStorage.setItem(topicPrefix + id, JSON.stringify({from: count, seen: count}));
      refreshTopic(card);
    };
    topics.addEventListener("click", event => {
      const button = event.target.closest("button[data-follow],button[data-seen]");
      if (!button) return;
      const card = button.closest("[data-topic]");
      const mark = refreshTopic(card);
      const count = Number(card.dataset.count);
      const key = topicPrefix + card.dataset.topic;
      const status = card.querySelector("[data-topic-actions] [role=status]");
      try {
        if (button.hasAttribute("data-seen") && mark) {
          localStorage.setItem(key, JSON.stringify({from: mark.from, seen: count}));
          status.textContent = "已读到本次核对";
        } else if (button.hasAttribute("data-follow")) {
          if (mark) localStorage.removeItem(key);
          else localStorage.setItem(key, JSON.stringify({from: count, seen: count}));
          status.textContent = mark ? "已取消关注" : "已保存关注";
        }
        refreshTopic(card);
      } catch {
        status.textContent = "本机存储失败，请检查浏览器设置。";
      }
    });
    window.addEventListener("storage", event => {
      if (event.key === null || event.key.startsWith(topicPrefix)) topicCards.forEach(refreshTopic);
    });
    const calc = topics.querySelector("[data-calc]");
    if (calc) {
      calc.hidden = false;
      const sales = calc.querySelector("[data-sales]");
      const rate = calc.querySelector("[data-rate]");
      const estimate = calc.querySelector("[data-estimate]");
      calc.addEventListener("input", () => {
        const amount = sales.valueAsNumber * rate.valueAsNumber / 100;
        estimate.textContent = !sales.value || !rate.value ? "" :
          (sales.validity.valid && rate.validity.valid && Number.isFinite(amount)
            ? "按输入假设，支付佣金 " + amount.toFixed(2) + " 元，获流量券面额 " + amount.toFixed(2) + " 元。"
            : "请核对成交额和 0–100% 的假设佣金率。");
      });
    }
  }
  loadFeedback();
})();
"""
SCRIPT_HASH = b64encode(sha256(SCRIPT.encode("utf-8")).digest()).decode("ascii")
