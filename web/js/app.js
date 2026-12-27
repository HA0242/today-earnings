// 今天挣了多少钱 · 网页版界面。对应安卓版 ui/ 目录下的四个页面。
import {
  D, YM, Cycle, DayTime, EarningsCalc, Fmt, Phase, UPDATE_MODES,
  activeRole, decode, encode, initialData, leaveFactor, localNow, newLeave, newOvertime,
  newRole, nextFire, normalized, segmentValid, uuid,
} from "./core.js";

const APP_VERSION = "1.2.1";
const STORAGE_KEY = "today-earnings.data.v1";
const TIP_KEY = "today-earnings.install-tip-dismissed";

// ───────────────────────── 存储 ─────────────────────────

function load() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw == null) {
    const d = initialData();
    save(d);
    return d;
  }
  try {
    return decode(raw);
  } catch {
    // 数据损坏：保留一份副本再用全新数据启动，避免静默丢数据。
    try { localStorage.setItem(`today-earnings.corrupt-${Date.now()}`, raw); } catch {}
    const d = initialData();
    save(d);
    return d;
  }
}

function save(data) {
  try {
    localStorage.setItem(STORAGE_KEY, encode(data));
  } catch {
    toast("保存失败：存储空间不足");
  }
}

// ───────────────────────── 状态 ─────────────────────────

const state = {
  data: load(),
  tab: "home",
  calYm: null, // 日历当前显示的周期（null = 今天所在周期）
  statsYm: null,
  editing: null, // 正在编辑的日期
  renderedToday: null,
  startDialogOpen: false,
  updateReady: null, // 有新版本时为等待中的 service worker
};

const role = () => activeRole(state.data);

function makeCalc() {
  const r = role();
  const { today, nowSec } = localNow();
  return new EarningsCalc(r.settings, r.ledger, today, nowSec);
}

/** 修改数据：规范化 → 保存 → 重新渲染（rerender=false 用于输入框逐字保存，避免光标跳动）。 */
function commit(next, rerender = true) {
  state.data = normalized(next);
  save(state.data);
  if (rerender) render();
}

function updateActive(fn, rerender = true) {
  const d = state.data;
  commit({ ...d, roles: d.roles.map((r) => (r.id === d.activeRoleId ? fn(r) : r)) }, rerender);
}

const setSettings = (patch, rerender = true) =>
  updateActive((r) => ({ ...r, settings: { ...r.settings, ...patch } }), rerender);

const setLedger = (patch, rerender = true) =>
  updateActive((r) => ({ ...r, ledger: { ...r.ledger, ...patch } }), rerender);

function updateRecord(date, fn, rerender = true) {
  updateActive((r) => {
    const cur = r.ledger.records[date] ?? { leave: null, overtime: null };
    const next = fn(cur);
    const records = { ...r.ledger.records };
    if (!next.leave && !next.overtime) delete records[date];
    else records[date] = next;
    return { ...r, ledger: { ...r.ledger, records } };
  }, rerender);
}

function toggleWorkday(date) {
  updateActive((r) => {
    const ym = YM.fromDate(date);
    const key = YM.key(ym);
    const day = D.day(date);
    const cur = new Set(r.ledger.plans[key] ?? YM.defaultWorkdays(ym));
    cur.has(day) ? cur.delete(day) : cur.add(day);
    return { ...r, ledger: { ...r.ledger, plans: { ...r.ledger.plans, [key]: [...cur].sort((a, b) => a - b) } } };
  });
}

function switchRole(id) {
  if (id === state.data.activeRoleId || !state.data.roles.some((r) => r.id === id)) return;
  state.editing = null;
  commit({ ...state.data, activeRoleId: id });
}

// ───────────────────────── 小工具 ─────────────────────────

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (v, f = 2) => `¥${Fmt.money(v, f)}`;
const isStandalone = () => window.navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

let toastTimer = 0;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

/**
 * 弹出对话框，返回被点按钮的 value；带输入框时返回 { value, text }。
 * buttons: [{ label, value, style: "primary" | "danger" | "cancel" }]
 */
function dialog({ title, message = "", input = null, buttons, stack = false, dismissValue = null }) {
  return new Promise((resolve) => {
    const root = $("#dialog-root");
    const wrap = document.createElement("div");
    wrap.className = "dialog-wrap";
    wrap.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true">
        <div class="c">
          <h3>${esc(title)}</h3>
          ${message ? `<p>${esc(message)}</p>` : ""}
          ${input ? `<input class="field" maxlength="${input.maxLength ?? 20}" placeholder="${esc(input.placeholder ?? "")}" value="${esc(input.value ?? "")}">` : ""}
        </div>
        <div class="btns ${stack ? "stack" : ""}">
          ${buttons.map((b, i) => `<button data-i="${i}" class="${b.style ?? ""}">${esc(b.label)}</button>`).join("")}
        </div>
      </div>`;
    root.appendChild(wrap);
    const field = $("input", wrap);
    const needText = buttons.map((b) => b.style !== "cancel" && !!input);
    const sync = () => {
      wrap.querySelectorAll(".btns button").forEach((btn, i) => {
        btn.disabled = needText[i] && !field.value.trim();
      });
    };
    const close = (value) => {
      wrap.remove();
      resolve(input ? { value, text: field.value } : value);
    };
    if (field) {
      field.addEventListener("input", sync);
      field.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && field.value.trim()) {
          const primary = buttons.find((b) => b.style === "primary") ?? buttons[buttons.length - 1];
          close(primary.value);
        }
      });
      sync();
      setTimeout(() => field.focus(), 50);
    }
    wrap.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-i]");
      if (btn) close(buttons[Number(btn.dataset.i)].value);
      else if (e.target === wrap && dismissValue !== undefined && dismissValue !== null) close(dismissValue);
    });
  });
}

// ───────────────────────── 共用片段 ─────────────────────────

function roleSwitcher() {
  const d = state.data;
  const r = role();
  if (d.roles.length <= 1) return `<div class="role-switch"><span class="name">${esc(r.name)}</span></div>`;
  return `
    <label class="role-switch">
      <select data-change="switchRole" aria-label="切换角色">
        ${d.roles.map((x) => `<option value="${esc(x.id)}" ${x.id === d.activeRoleId ? "selected" : ""}>${esc(x.name)}</option>`).join("")}
      </select>
      <span class="caret">▾</span>
    </label>`;
}

function monthNav(ym, startDay, title, prevAction, nextAction, canNext) {
  const range = Cycle.rangeText(ym, startDay);
  return `
    <div class="month-nav">
      <button data-action="${prevAction}" aria-label="上个月">‹</button>
      <div class="title"><b>${esc(title)}</b>${range ? `<small class="num">${range}</small>` : ""}</div>
      <button data-action="${nextAction}" aria-label="下个月" ${canNext ? "" : "disabled"}>›</button>
    </div>`;
}

const periodWord = (startDay) => (startDay > 1 ? "本期" : "本月");

function badge(text, color, filled) {
  const style = filled
    ? `background:${color};color:#fff`
    : `border-color:color-mix(in srgb, ${color} 55%, transparent);color:color-mix(in srgb, ${color} 75%, transparent)`;
  return `<span class="badge" style="${style}">${text}</span>`;
}

// ───────────────────────── 首页 ─────────────────────────

function phaseTitle(c) {
  if (!c.todayIsWorkday) return "今天不上班 · 好好休息";
  const lv = c.todayRecord?.leave;
  if (lv) return `${lv.half ? "今日半天假" : "今日请假"} · ${lv.deduct ? "扣薪" : "带薪"}`;
  return {
    [Phase.NO_WORK]: "今天还没有安排上班时间段",
    [Phase.BEFORE_WORK]: "还没到上班时间",
    [Phase.WORKING]: "正在赚钱中",
    [Phase.RESTING]: "休息中收入暂停",
    [Phase.AFTER_WORK]: "今日收入已到账",
    [Phase.DAY_OFF]: "今天不上班",
  }[c.phase];
}

function phaseDetail(c) {
  const fee = c.overtimeFee(c.today);
  const extra = fee > 0 ? ` · 已含加班费 +${money(fee)}` : "";
  if (!c.todayIsWorkday) return `今天不在本月工作日历中，收入已暂停${extra}`;
  const lv = c.todayRecord?.leave;
  if (lv) {
    const note = lv.note ? `备注：${lv.note}` : "";
    if (lv.deduct && lv.half) return `半天假 · 当天收入最多到日薪的一半${note ? ` · ${note}` : ""}${extra}`;
    if (lv.deduct) return (note || "今天收入已暂停 · 记一笔加班仍会计入") + extra;
    return `带薪假 · ${note || "收入照常累计"}${extra}`;
  }
  switch (c.phase) {
    case Phase.NO_WORK: return "到设置里添加上班时间段";
    case Phase.BEFORE_WORK: return `${Fmt.duration(c.remainingSeconds)} 后开始上班${extra}`;
    case Phase.WORKING: return `已工作 ${Fmt.duration(c.elapsedWorkSeconds)} · 距下班还有 ${Fmt.duration(c.remainingSeconds)}${extra}`;
    case Phase.RESTING: return `${Fmt.duration(c.remainingSeconds)} 后继续开工 · 已工作 ${Fmt.duration(c.elapsedWorkSeconds)}${extra}`;
    case Phase.AFTER_WORK: return `今日共工作 ${Fmt.duration(c.workSeconds)} · 日薪已全部到账${extra}`;
    default: return "今天不上班";
  }
}

function phaseDot(c) {
  if (c.todayRecord?.leave) return "var(--muted)";
  if (c.phase === Phase.WORKING) return "var(--positive)";
  if (c.phase === Phase.RESTING) return "var(--accent)";
  return "var(--muted)";
}

/** 今日时间轴：按上班时间段画出工作块，休息时段留空，竖线标出“现在”。 */
function timelineCard(c, segments) {
  const ivs = DayTime.mergedIntervals(segments);
  if (!ivs.length) {
    return `<section class="card tl"><div class="card-title"><span>今日时间轴</span></div><p class="hint">还没有上班时间段，<button class="btn link" style="padding:0;font-size:11px" data-action="tab" data-tab="settings">去设置</button></p></section>`;
  }
  const start = ivs[0][0], end = ivs[ivs.length - 1][1], span = end - start;
  const pos = (sec) => ((sec - start) / span) * 100;
  const now = c.nowSec;
  const working = c.todayIsWorkday && !(c.todayRecord?.leave?.deduct && !c.todayRecord.leave.half);
  const blocks = ivs.map(([a, b]) => {
    const fill = working ? Math.min(1, Math.max(0, (now - a) / (b - a))) : 0;
    return `<div class="tl-block ${working ? "" : "off"}" style="left:${pos(a).toFixed(3)}%;width:${(pos(b) - pos(a)).toFixed(3)}%">
      <div class="tl-fill" style="transform:scaleX(${fill.toFixed(4)})"></div></div>`;
  }).join("");
  const showNow = working && now > start && now < end;
  const marker = showNow ? `<div class="tl-now" style="left:${pos(now).toFixed(3)}%"></div>` : "";
  // 时间段边界的刻度文字（首尾 + 中间休息的起止）
  const ticks = [];
  ivs.forEach(([a, b], i) => {
    ticks.push({ at: a, align: i === 0 ? "start" : "mid" });
    ticks.push({ at: b, align: i === ivs.length - 1 ? "end" : "mid" });
  });
  const tickHtml = ticks.map((t) => `<span class="tl-tick ${t.align}" style="left:${pos(t.at).toFixed(3)}%">${Fmt.time(t.at)}</span>`).join("");

  const pct = Math.round(Math.min(1, Math.max(0, c.todayProgress)) * 100);
  let stats;
  if (!c.todayIsWorkday) {
    let nextWork = null;
    for (let i = 1; i <= 31 && !nextWork; i++) { const d = D.addDays(c.today, i); if (c.isWorkday(d)) nextWork = d; }
    stats = [
      ["今天", "休息日"],
      ["每天工时", Fmt.durationMinutes(c.workSeconds / 60)],
      ["下个工作日", nextWork ? `${D.month(nextWork)}/${D.day(nextWork)} ${Fmt.weekday(nextWork)}` : "—"],
    ];
  } else {
    const remainLabel = { [Phase.BEFORE_WORK]: "距上班", [Phase.RESTING]: "距开工", [Phase.WORKING]: "距下班" }[c.phase] ?? "状态";
    const remain = c.phase === Phase.AFTER_WORK ? "已下班" : c.phase === Phase.NO_WORK ? "—" : Fmt.duration(c.remainingSeconds);
    stats = [["已工作", Fmt.duration(c.elapsedWorkSeconds)], [remainLabel, remain], ["进度", `${pct}%`]];
  }
  return `
    <section class="card tl">
      <div class="card-title"><span>今日时间轴</span><span class="num tl-pct">${pct}%</span></div>
      <div class="tl-track">${blocks}${marker}</div>
      <div class="tl-ticks num">${tickHtml}</div>
      <div class="tl-stats">${stats.map(([k, v]) => `<div><div class="t">${k}</div><div class="v num">${v}</div></div>`).join("")}</div>
    </section>`;
}

/** 本月进度：已挣 / 预计全月。 */
function monthCard(c, ym, startDay) {
  const s = c.monthSummary(ym);
  const earned = c.monthEarnings(ym);
  const p = s.expectedMonth > 0 ? Math.min(1, earned / s.expectedMonth) : 0;
  const range = Cycle.rangeText(ym, startDay);
  const extras = [
    s.leaveDeduction > 0 ? `<span class="neg">请假 -${money(s.leaveDeduction, 0)}</span>` : "",
    s.overtimeFee > 0 ? `<span class="pos">加班 +${money(s.overtimeFee, 0)}</span>` : "",
  ].filter(Boolean).join("");
  return `
    <section class="card mcard" data-action="tab" data-tab="stats">
      <div class="card-title"><span>${periodWord(startDay)}已挣${range ? ` · <span class="num">${range}</span>` : ""}</span><span class="chev">›</span></div>
      <div class="mrow">
        <span class="mv num">${money(earned)}</span>
        <span class="mexp num">/ ${money(s.expectedMonth, 0)}</span>
      </div>
      <div class="bar"><div style="transform:scaleX(${p.toFixed(4)})"></div></div>
      <div class="mmeta num">
        <span>工作日 ${c.elapsedWorkdays(ym)} / ${s.workdays} 天</span>
        <span class="mextras">${extras || `完成 ${Math.round(p * 100)}%`}</span>
      </div>
    </section>`;
}

// ───────── 摸鱼 ─────────

// 自绘线条图标（24×24，描边随文字颜色变化）
const FISH_ICONS = {
  // 马桶：水箱 + 座圈 + 底座
  toilet: '<rect x="4.25" y="2.75" width="6.5" height="8.25" rx="1.4"/><path d="M3.25 11h17.5"/><path d="M4.75 11c.4 3.3 2.9 5.5 6.3 5.5h1.8c3.4 0 6.1-2.2 6.9-5.5"/><path d="M9 16.4 8.25 21.25h8.5L16 16.4"/>',
  // 水杯：杯身 + 水位线 + 水滴
  water: '<path d="M6 4.25h12l-1.5 15.5a1.6 1.6 0 0 1-1.6 1.5H9.1a1.6 1.6 0 0 1-1.6-1.5z"/><path d="M6.9 10.75c1.7-.9 3.4-.9 5.1 0s3.4.9 5.1 0"/><path d="M12 13.5c.9 1.1 1.4 1.9 1.4 2.6a1.4 1.4 0 0 1-2.8 0c0-.7.5-1.5 1.4-2.6z"/>',
  // 手机：机身 + 听筒 + 屏幕上的“通知”
  phone: '<rect x="6.5" y="2.25" width="11" height="19.5" rx="2.6"/><path d="M10.5 5.25h3"/><path d="M9.5 10.5h5M9.5 13.5h3"/><path d="M11 18.25h2"/>',
  // 咖啡：杯身 + 把手 + 两缕热气 + 碟子
  coffee: '<path d="M4.75 9.25h11v4.5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M15.75 10.75h1.5a2.4 2.4 0 0 1 0 4.8h-1.8"/><path d="M8.25 2.75c-.9 1.1.9 2 0 3.25M12.25 2.75c-.9 1.1.9 2 0 3.25"/><path d="M3.75 21.25h14"/>',
  // 溜达：两只脚印
  walk: '<path d="M7.6 3.25c1.7 0 2.6 1.7 2.6 3.9 0 1.8-.6 3.1-.9 4.4H6.2c-.4-1.3-1.1-2.6-1.1-4.4 0-2.2.9-3.9 2.5-3.9z"/><path d="M6.4 14.25h3v1.1a1.5 1.5 0 0 1-3 0z"/><path d="M16.4 7.75c1.6 0 2.5 1.7 2.5 3.9 0 1.8-.7 3.1-1.1 4.4h-3.1c-.3-1.3-.9-2.6-.9-4.4 0-2.2.9-3.9 2.6-3.9z"/><path d="M14.6 18.75h3v1.1a1.5 1.5 0 0 1-3 0z"/>',
  // 发呆：放空的脸 + 头顶的“…”
  daze: '<circle cx="10.5" cy="13.75" r="7.75"/><path d="M7.25 12.75h2M11.75 12.75h2"/><path d="M8.75 17h3.5"/><circle cx="17" cy="5.6" r=".85" fill="currentColor" stroke="none"/><circle cx="20" cy="2.9" r="1.35" fill="currentColor" stroke="none"/>',
  // 兜底：一条小鱼
  fish: '<path d="M2.75 12c2.6-3.6 6.8-5.4 10.9-3.6L19.75 5v14l-6.1-3.4C9.55 17.4 5.35 15.6 2.75 12z"/><path d="M7.5 11.25h.01" stroke-width="2.4"/>',
};
const fishIcon = (id, cls = "fi") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${FISH_ICONS[id] ?? FISH_ICONS.fish}</svg>`;

const FISH = [
  { id: "toilet", label: "带薪如厕" },
  { id: "water", label: "接水" },
  { id: "phone", label: "刷手机" },
  { id: "coffee", label: "喝咖啡" },
  { id: "walk", label: "溜达" },
  { id: "daze", label: "发呆" },
];
const fishKind = (id) => FISH.find((f) => f.id === id) ?? { id: "fish", label: "摸鱼" };
const todayFish = (c) => role().ledger.fish?.[c.today] ?? [];
const activeFish = () => {
  const fish = role().ledger.fish ?? {};
  for (const list of Object.values(fish)) for (const f of list) if (f.end == null) return f;
  return null;
};

/** 计时器文字：05:23 / 1:05:23 */
function clock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(x).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
const hm = (ms) => { const t = new Date(ms); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };

function fishCard(c) {
  const now = Date.now();
  const list = todayFish(c);
  const active = list.find((f) => f.end == null);
  const totalSec = list.reduce((s, f) => s + ((f.end ?? now) - f.start) / 1000, 0);
  const totalMoney = list.reduce((s, f) => s + c.fishEarned(f.start, f.end ?? now), 0);
  const done = list.filter((f) => f.end != null).slice().reverse();

  let live = "";
  if (active) {
    const k = fishKind(active.kind);
    const paidNow = c.fishPaid && c.phase === Phase.WORKING;
    live = `
      <div class="fish-live">
        <span class="fish-live-icon">${fishIcon(k.id, "fli")}</span>
        <div class="fish-live-main">
          <div class="fish-live-label">${k.label}中…</div>
          <div class="fish-live-time num">${clock((now - active.start) / 1000)}</div>
          <div class="fish-live-sub">${paidNow ? "老板正在为你买单" : !c.fishPaid ? "今天不计薪，这段不算钱" : "现在不在上班时间，这会儿不算钱"}</div>
        </div>
        <div class="fish-live-right">
          <div class="fish-live-money num">+${money(c.fishEarned(active.start, now))}</div>
          <button class="btn fish-stop" data-action="fishStop">结束</button>
        </div>
      </div>`;
  }

  const buttons = FISH.map((k) => `
    <button class="fish-btn ${active?.kind === k.id ? "on" : ""}" data-action="fish" data-kind="${k.id}">
      ${fishIcon(k.id)}<span>${k.label}</span>
    </button>`).join("");

  const rows = done.slice(0, 6).map((f) => {
    const k = fishKind(f.kind);
    const earned = c.fishEarned(f.start, f.end);
    return `
      <div class="fish-row">
        <span class="fish-row-icon">${fishIcon(k.id)}</span>
        <span class="fish-row-main"><b>${k.label}</b><small class="num">${hm(f.start)}–${hm(f.end)} · ${Fmt.duration((f.end - f.start) / 1000)}</small></span>
        <span class="fish-row-money num ${earned > 0.005 ? "" : "muted"}">${earned > 0.005 ? `+${money(earned)}` : "不算钱"}</span>
        <button class="fish-del" data-action="fishDel" data-id="${esc(f.id)}" aria-label="删除这条">×</button>
      </div>`;
  }).join("");

  return `
    <section class="card fish">
      <div class="card-title">
        <span>摸鱼时间</span>
        ${list.length ? `<span class="fish-total num">${Fmt.duration(totalSec)} · <b>+${money(totalMoney)}</b></span>` : ""}
      </div>
      ${live}
      <div class="fish-grid">${buttons}</div>
      ${rows ? `<div class="fish-list">${rows}${done.length > 6 ? `<p class="hint" style="text-align:center;margin-top:6px">还有 ${done.length - 6} 条更早的记录</p>` : ""}</div>`
        : active ? "" : `<p class="hint" style="margin-top:10px">点一下开始计时，看看摸鱼这会儿赚了多少。只算上班时间段内的部分。</p>`}
    </section>`;
}

/** 大字下面的说明：时间相关的信息已经放在时间轴里，这里只说请假、休息、加班这些特殊情况。 */
function heroNote(c) {
  if (!c.todayIsWorkday || c.todayRecord?.leave || c.phase === Phase.NO_WORK) return phaseDetail(c);
  const fee = c.overtimeFee(c.today);
  return fee > 0 ? `已含今日加班费 +${money(fee)}` : "";
}

function renderHome(c) {
  const r = role();
  const st = r.settings;
  const ym = c.periodOf(c.today);
  const showTip = !isStandalone() && !localStorage.getItem(TIP_KEY);
  const earned = c.displayEarnedToday;
  const amount = Fmt.money(earned);
  const next = st.updateMode === "整点" ? `整点模式 · 下次刷新 ${String(nextFire("整点", new Date()).getHours()).padStart(2, "0")}:00` : "";

  return `
    <div class="screen home">
      ${state.updateReady ? `<button class="update-banner" data-action="applyUpdate">有新版本 · 点这里更新</button>` : ""}
      <div class="topbar">
        ${roleSwitcher()}
        <span class="today num">${D.month(c.today)}月${D.day(c.today)}日 ${Fmt.weekday(c.today)}</span>
      </div>
      <section class="hero">
        <div class="status"><span class="dot" style="background:${phaseDot(c)}"></span><span>${esc(phaseTitle(c))}</span></div>
        <div class="amount"><span class="yen">¥</span><span class="big num ${amount.length > 9 ? "long" : ""}">${amount}</span></div>
        ${heroNote(c) ? `<div class="detail">${esc(heroNote(c))}</div>` : ""}
      </section>
      ${timelineCard(c, st.segments)}
      <section class="rates">
        <div class="card"><div class="t">日薪</div><div class="v num">${money(c.dailyIncome(ym))}</div></div>
        <div class="card"><div class="t">时薪</div><div class="v num">${money(c.hourlyIncome(ym))}</div></div>
        <div class="card"><div class="t">每秒</div><div class="v num">${money(c.perSecondIncome(ym), 4)}</div></div>
      </section>
      ${monthCard(c, ym, st.cycleStartDay)}
      ${fishCard(c)}
      ${next ? `<p class="hint" style="text-align:center">${next}</p>` : ""}
      ${showTip ? `
        <section class="card install-tip">
          <div class="card-title"><span>装到主屏幕</span><button class="btn link" style="padding:0" data-action="dismissTip">知道了</button></div>
          用 <b>Safari</b> 打开本页 → 点底部 <b>分享</b> 按钮 → 选 <b>添加到主屏幕</b>。之后从主屏幕图标打开，就像普通 App 一样全屏使用，断网也能用。
        </section>` : ""}
    </div>`;
}

/** 首次使用：问“本月已挣”从哪天算起。恰好是 1 号就不用问。 */
async function maybeAskStartDate(c) {
  const r = role();
  if (r.ledger.startDate || state.startDialogOpen) return;
  if (D.day(c.today) === 1) return setLedger({ startDate: c.today });
  state.startDialogOpen = true;
  const roleId = r.id;
  const pick = await dialog({
    title: "从哪天开始计入收入？",
    message: `今天是 ${D.month(c.today)} 月 ${D.day(c.today)} 日，不是月初。请选择“本月已挣”从哪天开始算；之后可以在设置里修改。`,
    buttons: [
      { label: "从本月 1 日算", value: "first", style: "primary" },
      { label: "从今天算", value: "today" },
    ],
    stack: true,
  });
  state.startDialogOpen = false;
  if (state.data.activeRoleId !== roleId) return render();
  setLedger({ startDate: pick === "first" ? D.of(D.year(c.today), D.month(c.today), 1) : c.today });
}

// ───────────────────────── 日历 ─────────────────────────

function renderCalendar(c) {
  const r = role();
  const startDay = r.settings.cycleStartDay;
  const current = c.periodOf(c.today);
  const shown = state.calYm ?? current;
  const canNext = shown < current + 1; // 只开放到下个月，用来提前调整大小周
  const s = c.monthSummary(shown);
  const dates = c.periodDates(shown);
  const blanks = D.dow(dates[0]) - 1;

  const cells = dates.map((date) => {
    const rec = r.ledger.records[date];
    const leave = rec?.leave, ot = rec?.overtime;
    const isWork = c.isWorkday(date);
    const hasBase = isWork && !leave?.deduct;
    const hasOt = ot?.paid === true;
    const showMonth = D.day(date) === 1 || date === dates[0];
    const cls = ["cell", isWork && "work", (hasBase || hasOt) && "box", date === c.today && "today", date > c.today && "future"]
      .filter(Boolean).join(" ");
    const badges = [
      isWork && !leave ? badge("班", "var(--accent)", true) : "",
      leave ? badge(leave.half ? "半假" : "假", "var(--negative)", !leave.deduct) : "",
      ot ? badge("加", "var(--positive)", ot.paid) : "",
    ].join("");
    return `
      <button class="${cls}" data-action="editDay" data-date="${date}" aria-label="${D.month(date)}月${D.day(date)}日">
        <span class="n num ${showMonth ? "small" : ""}">${showMonth ? `${D.month(date)}/${D.day(date)}` : D.day(date)}</span>
        <span class="badges">${badges}</span>
      </button>`;
  });

  return `
    <div class="screen">
      ${roleSwitcher()}
      ${monthNav(shown, startDay, YM.title(shown), "calPrev", "calNext", canNext)}
      <section class="card summary">
        <div class="head">
          <span class="t">${periodWord(startDay)}已挣</span>
          <span class="v num" data-live="month" data-ym="${shown}">${money(c.monthEarnings(shown))}</span>
        </div>
        <div class="items">
          <div><div class="t">工作日</div><div class="v num secondary">${s.workdays} 天</div></div>
          <div><div class="t">预计全月</div><div class="v num secondary">${money(s.expectedMonth)}</div></div>
          <div><div class="t">请假扣款</div><div class="v num ${s.leaveDeduction > 0 ? "neg" : "muted"}">${s.leaveDeduction > 0 ? `-${money(s.leaveDeduction)}` : "—"}</div></div>
          <div><div class="t">加班费</div><div class="v num ${s.overtimeFee > 0 ? "pos" : "muted"}">${s.overtimeFee > 0 ? `+${money(s.overtimeFee)}` : "—"}</div></div>
        </div>
      </section>
      <section class="card grid">
        <div class="wk">${["一", "二", "三", "四", "五", "六", "日"].map((w) => `<span>${w}</span>`).join("")}</div>
        <div class="days">${"<span></span>".repeat(blanks)}${cells.join("")}</div>
      </section>
      <section>
        <div class="legend">
          <span><span class="box-sample"></span>挣钱</span>
          <span>${badge("班", "var(--accent)", true)}上班</span>
          <span>${badge("假", "var(--negative)", true)}请假</span>
          <span>${badge("加", "var(--positive)", true)}加班</span>
        </div>
        <p class="hint" style="margin-top:6px">实心 = 有钱 · 空心 = 没钱。点日期可以编辑上班 / 请假 / 加班；可以翻到下个月提前调整大小周。</p>
      </section>
    </div>`;
}

function renderDayEditor(c, date) {
  const ym = c.periodOf(date);
  const isWork = c.isWorkday(date);
  const rec = role().ledger.records[date];
  const leave = rec?.leave, ot = rec?.overtime;
  const sw = (action, on) => `<label class="switch"><input type="checkbox" data-change="${action}" ${on ? "checked" : ""}><span></span></label>`;
  const chips = (action, options, selected) =>
    `<div class="chips">${options.map((o, i) => `<button class="chip ${i === selected ? "on" : ""}" data-action="${action}" data-i="${i}">${o}</button>`).join("")}</div>`;
  const MULTS = [1, 1.5, 2, 3];

  let leavePart;
  if (isWork || leave) {
    leavePart = `
      <div class="sw-row">请假 ${sw("leaveOn", !!leave)}</div>
      ${leave ? `
        ${chips("leaveHalf", ["整天", "半天"], leave.half ? 1 : 0)}
        ${chips("leaveDeduct", ["扣钱", "不扣钱"], leave.deduct ? 0 : 1)}
        ${leave.deduct ? `<div class="neg" style="font-size:12px">扣款 -${money(c.dailyIncome(ym) * leaveFactor(leave))}（${leave.half ? "半天，日薪的一半" : "整天日薪"}）</div>` : ""}
        <input class="field" data-input="leaveNote" placeholder="请假备注（可选）" maxlength="60" value="${esc(leave.note)}">` : ""}
      ${!isWork ? `<p class="hint">这天是休息日，请假不会扣钱，可以关掉。</p>` : ""}`;
  } else {
    leavePart = `<p class="hint" style="font-size:12px">休息日不能记请假。</p>`;
  }

  return `
    <div class="sheet" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <div class="top">
        <div>
          <h2>${D.month(date)}月${D.day(date)}日 · ${Fmt.weekday(date)}</h2>
          <div class="secondary" style="font-size:13px">${isWork ? `工作日 · 日薪 ${money(c.dailyIncome(ym))}` : "休息日 · 不计薪"}</div>
        </div>
        <button class="btn link" data-action="closeSheet">完成</button>
      </div>
      <div class="body" style="margin-top:14px">
        <div class="sw-row">这天上班 ${sw("workday", isWork)}</div>
        <p class="hint">提示：修改工作日会改变当期的日薪（月薪 ÷ 工作日数），当期已过去的日子也会跟着变。</p>
        <hr class="divider">
        ${leavePart}
        <hr class="divider">
        <div class="sw-row">加班 ${sw("otOn", !!ot)}</div>
        ${ot ? `
          ${chips("otPaid", ["加钱", "不加钱"], ot.paid ? 0 : 1)}
          <div class="row">
            <span class="secondary" style="font-size:14px">时长</span>
            <div class="stepper">
              <button data-action="otHours" data-d="-0.5" ${ot.hours <= 0.5 ? "disabled" : ""} aria-label="减少">−</button>
              <span class="val num">${Fmt.hours(ot.hours)} 小时</span>
              <button data-action="otHours" data-d="0.5" ${ot.hours >= 24 ? "disabled" : ""} aria-label="增加">+</button>
            </div>
          </div>
          ${ot.paid ? `
            ${chips("otMult", MULTS.map((m) => `${m} 倍`), Math.max(0, MULTS.indexOf(ot.multiplier)))}
            <div class="pos" style="font-size:12px">加班费 +${money(c.hourlyIncome(ym) * ot.hours * ot.multiplier)}</div>` : ""}
          <input class="field" data-input="otNote" placeholder="加班备注（可选）" maxlength="60" value="${esc(ot.note)}">` : ""}
      </div>
    </div>`;
}

function renderSheet(c) {
  const root = $("#sheet-root");
  const date = state.editing;
  if (!date || state.tab !== "calendar") {
    root.innerHTML = "";
    return;
  }
  // 已经打开时只做局部更新：不重播弹出动画，滚动位置不变
  patch(root, `<div class="overlay" data-action="overlay">${renderDayEditor(c, date)}</div>`, false);
}

// ───────────────────────── 统计 ─────────────────────────

function renderStats(c) {
  const r = role();
  const startDay = r.settings.cycleStartDay;
  const current = c.periodOf(c.today);
  const shown = state.statsYm ?? current;
  const isCurrent = shown === current;
  const s = c.monthSummary(shown);
  const records = c.monthRecords(shown);
  const tag = (text, color, bg) => `<span class="tag" style="color:${color};background:${bg}">${esc(text)}</span>`;

  const rows = records.map(([date, rec]) => {
    const impact = c.recordImpact(date);
    const tags = [];
    if (rec.leave) {
      const kind = rec.leave.half ? "半天假" : "请假";
      tags.push(rec.leave.deduct ? tag(`${kind} · 扣薪`, "var(--negative)", "var(--negative-13)") : tag(`${kind} · 带薪`, "var(--accent)", "var(--accent-13)"));
    }
    if (rec.overtime) {
      const ot = rec.overtime;
      const mult = ot.multiplier !== 1 ? ` ×${ot.multiplier}` : "";
      tags.push(tag(`加班 ${Fmt.hours(ot.hours)} 小时${mult}${ot.paid ? "" : " · 不加钱"}`, "var(--positive)", "var(--positive-13)"));
    }
    const note = [rec.leave?.note, rec.overtime?.note].filter(Boolean).join(" / ");
    const right =
      impact > 0.005 ? `<span class="r num pos">+${money(impact)}</span>`
      : impact < -0.005 ? `<span class="r num neg">-${money(-impact)}</span>`
      : `<span class="r muted">${rec.leave ? "不扣钱" : "不加钱"}</span>`;
    return `
      <div class="record">
        <div class="l">
          <div class="d num">${D.month(date)}月${D.day(date)}日 · ${Fmt.weekday(date)} ${date === c.today ? tag("今天", "var(--accent)", "var(--accent-13)") : ""}</div>
          <div class="tags">${tags.join("")}</div>
          ${note ? `<div class="note">${esc(note)}</div>` : ""}
        </div>
        ${right}
      </div>`;
  });

  return `
    <div class="screen">
      ${roleSwitcher()}
      ${monthNav(shown, startDay, `${YM.title(shown)} 挣钱报告`, "statsPrev", "statsNext", shown < current)}
      <section class="card stats-hero">
        <div class="amount"><span class="yen">¥</span><span class="big num" data-live="month-plain" data-ym="${shown}">${Fmt.money(c.monthEarnings(shown))}</span></div>
        <div class="meta num"><span>预计全月 ${money(s.expectedMonth)}</span><span>工作日 ${s.workdays} 天</span></div>
      </section>
      <section class="three">
        <div class="card"><div class="t">工作日</div><div class="v num">${s.workdays} 天</div>${isCurrent ? `<div class="s">已过 ${c.elapsedWorkdays(shown)} 天</div>` : ""}</div>
        <div class="card"><div class="t">请假</div><div class="v num">${Fmt.days(s.leaveDays)} 天</div>${s.leaveDays > 0 ? `<div class="s">扣薪 ${Fmt.days(s.leaveDeductDays)} · 带薪 ${Fmt.days(s.leaveDays - s.leaveDeductDays)}</div>` : ""}</div>
        <div class="card"><div class="t">加班</div><div class="v num">${Fmt.hours(s.overtimeHours)} 小时</div>${s.overtimeFee > 0 ? `<div class="s pos">+${money(s.overtimeFee)}</div>` : ""}</div>
      </section>
      ${records.length ? `
        <section class="card">
          <div class="card-title"><span>${periodWord(startDay)}记录</span><span style="font-weight:400;letter-spacing:0">${records.length} 条</span></div>
          ${rows.join("")}
        </section>` : `<p class="hint" style="text-align:center">这个月还没有请假或加班记录。</p>`}
    </div>`;
}

// ───────────────────────── 设置 ─────────────────────────

const SALARY_PATTERN = /^\d{0,8}(\.\d{0,2})?$/;
const salaryText = (v) => (v % 1 === 0 ? String(v) : v.toFixed(2));
const minutesToInput = (m) => (m >= 1440 ? "23:59" : Fmt.minutesText(m));

function cycleHint(startDay, ym) {
  const range = Cycle.rangeText(ym, startDay);
  return range == null
    ? "按自然月计算：每月 1 日至月末。"
    : `当前周期 ${range}，按结束日所在月命名（算作 ${YM.month(ym)} 月）。月薪、日薪、统计都按这个周期计算；改起算日不会丢工作日安排。`;
}

function renderSettings(c) {
  const d = state.data;
  const r = role();
  const st = r.settings;
  const ym = c.periodOf(c.today);
  const ws = c.workSeconds;

  const roles = d.roles.map((x) => {
    const active = x.id === d.activeRoleId;
    const tags = [active && "当前使用", x.isPrimary && "主账户"].filter(Boolean).join(" · ");
    return `
      <div class="role-item ${active ? "active" : ""}">
        <button class="main" data-action="switchRole" data-id="${esc(x.id)}"><b>${esc(x.name)}</b>${tags ? `<small>${tags}</small>` : ""}</button>
        <button class="btn link" data-action="renameRole" data-id="${esc(x.id)}">改名</button>
        ${x.isPrimary ? "" : `<button class="btn link danger" data-action="deleteRole" data-id="${esc(x.id)}">删除</button>`}
      </div>`;
  });

  const segs = st.segments.map((s) => `
    <div class="seg">
      <div class="times">
        <input type="time" class="picker" data-change="segTime" data-id="${esc(s.id)}" data-which="start" value="${minutesToInput(s.start)}">
        <span class="arrow">→</span>
        <input type="time" class="picker" data-change="segTime" data-id="${esc(s.id)}" data-which="end" value="${minutesToInput(s.end)}">
      </div>
      <span class="dur">${Fmt.durationMinutes(s.end - s.start)}</span>
      <button class="btn link danger" data-action="delSeg" data-id="${esc(s.id)}">删除</button>
    </div>`);

  const cycleOptions = Array.from({ length: 28 }, (_, i) => i + 1)
    .map((day) => `<option value="${day}" ${day === st.cycleStartDay ? "selected" : ""}>${day === 1 ? "每月 1 日（自然月）" : `每月 ${day} 日`}</option>`)
    .join("");

  const mode = UPDATE_MODES.find((m) => m.label === st.updateMode) ?? UPDATE_MODES[0];

  return `
    <div class="screen">
      <h1 class="page-title">设置</h1>
      ${roleSwitcher()}

      <section class="card">
        <div class="card-title"><span>角色</span></div>
        ${roles.join("")}
        <button class="btn block" data-action="addRole">＋ 添加角色</button>
      </section>

      <section class="card">
        <div class="card-title"><span>收入参数 · ${esc(r.name)}</span></div>
        <label class="field-label" for="salary">月薪（元）</label>
        <input id="salary" class="field num" inputmode="decimal" autocomplete="off" data-input="salary" value="${salaryText(st.monthlySalary)}">
        <p class="hint neg" id="salary-err" style="margin-top:4px;color:var(--negative)" hidden>请输入月薪</p>
        <div class="row labeled" style="margin-top:6px">
          <span class="label">计费起算日</span>
          <select class="picker" data-change="cycleDay" >${cycleOptions}</select>
        </div>
        <p class="hint">${cycleHint(st.cycleStartDay, ym)}</p>
        <div class="row labeled">
          <span class="label">工作日历</span>
          <button class="btn link" data-action="tab" data-tab="calendar">当期 ${c.workdayCount(ym)} 天 · 去日历调整</button>
        </div>
        <div class="row labeled">
          <span class="label">时薪</span>
          <span class="secondary num" style="font-weight:600" id="s-hourly">${money(c.hourlyIncome(ym))}</span>
        </div>
        <hr class="divider">
        <div class="row labeled">
          <span class="label">收入起算日</span>
          <input type="date" class="picker" data-change="startDate" value="${r.ledger.startDate ?? ""}">
        </div>
        <p class="hint">早于起算日的日子不计入“${periodWord(st.cycleStartDay)}已挣”。</p>
      </section>

      <section class="card">
        <div class="card-title"><span>上班时间段 · ${esc(r.name)}</span></div>
        ${segs.join("") || `<p class="hint">还没有上班时间段。</p>`}
        <button class="btn block" data-action="addSeg">＋ 添加时间段</button>
        <div class="row labeled" style="margin-top:6px">
          <span class="label">每天工作时长</span>
          <span class="muted" style="font-size:12px">${ws > 0 ? `${Fmt.durationMinutes(ws / 60)}（按时间段自动计算）` : "未设置"}</span>
        </div>
        <p class="hint">结束时间必须晚于开始时间；重叠的时间段会自动合并。</p>
      </section>

      <section class="card">
        <div class="card-title"><span>刷新频率 · ${esc(r.name)}</span></div>
        <div class="chips">
          ${UPDATE_MODES.map((m) => `<button class="chip ${m.label === st.updateMode ? "on" : ""}" data-action="mode" data-mode="${m.label}">${m.label}</button>`).join("")}
        </div>
        <p class="hint" style="margin-top:8px">当前：${mode.description} · 金额只在 App 打开时按所选频率跳动，回到前台会立即按系统时间重算。</p>
      </section>

      <section class="card">
        <div class="card-title"><span>数据备份</span></div>
        <p class="secondary" style="font-size:12px;margin:0;line-height:1.6">数据只存在这台 iPhone 的这个 App 里。删掉主屏幕图标、清除 Safari 网站数据或换手机之前，请先导出备份。备份文件和安卓版通用。</p>
        <div class="row" style="justify-content:flex-start;margin-top:10px">
          <button class="btn" data-action="export">导出备份</button>
          <button class="btn" data-action="import">导入备份</button>
        </div>
      </section>

      ${isStandalone() ? "" : `
        <section class="card install-tip">
          <div class="card-title"><span>装到主屏幕</span></div>
          用 <b>Safari</b> 打开本页 → 点 <b>分享</b> → <b>添加到主屏幕</b>。注意：主屏幕 App 和 Safari 里的数据是分开存的，装好后请在主屏幕 App 里记账。
        </section>`}

      <p class="footer">今天挣了多少钱 ${APP_VERSION} · 网页版<br>数据只保存在本机，不联网、不上传。</p>
    </div>`;
}

// ───────────────────────── 局部更新 ─────────────────────────
// 数据变了不整页重建，只改动有变化的节点：开关、按钮还是原来那个元素，
// 所以滑动 / 变色动画照常播放，滚动位置和输入框焦点也不会丢。

function morphAttrs(from, to) {
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  if (from.tagName === "INPUT") {
    if (from.type === "checkbox") from.checked = to.hasAttribute("checked");
    else {
      // 正在打字的文本框不动它（否则光标会跳）；日期、时间选择器总是同步，非法值会被还原
      const typing = from === document.activeElement && (from.type === "text" || from.type === "search");
      const v = to.getAttribute("value") ?? "";
      if (!typing && from.value !== v) from.value = v;
    }
  }
}

function morphNode(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) {
    from.replaceWith(to);
    return;
  }
  if (from.nodeType === Node.TEXT_NODE) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  if (from.nodeType !== Node.ELEMENT_NODE) return;
  morphAttrs(from, to);
  morphChildren(from, to);
  if (from.tagName === "SELECT") {
    const sel = to.querySelector("option[selected]");
    if (sel && from.value !== sel.value) from.value = sel.value;
  }
}

function morphChildren(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes];
  for (let i = 0; i < b.length; i++) {
    if (i < a.length) morphNode(a[i], b[i]);
    else from.appendChild(b[i]);
  }
  for (let i = b.length; i < a.length; i++) a[i].remove();
}

/** 把 container 的内容更新成 html；replace = true 时直接整体替换（切换页面时用，会播放淡入）。 */
function patch(container, html, replace) {
  if (replace || !container.firstElementChild) {
    container.innerHTML = html;
    return;
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  morphChildren(container, tpl.content);
}

// ───────────────────────── 渲染 ─────────────────────────

let calc = makeCalc();

/** animate = true 时整页淡入（切换标签、翻月）；普通的数据修改不闪。 */
/** 前一天没点结束的摸鱼，在那天 24:00 自动结束。 */
function closeStaleFish() {
  const today = localNow().today;
  const fish = role().ledger.fish ?? {};
  const stale = Object.entries(fish).some(([k, list]) => k < today && list.some((f) => f.end == null));
  if (!stale) return;
  updateActive((r) => {
    const next = {};
    for (const [k, list] of Object.entries(r.ledger.fish ?? {})) {
      const [y, m, d] = k.split("-").map(Number);
      const midnight = new Date(y, m - 1, d + 1).getTime();
      next[k] = k < today ? list.map((f) => (f.end == null ? { ...f, end: Math.max(f.start, midnight) } : f)) : list;
    }
    return { ...r, ledger: { ...r.ledger, fish: next } };
  }, false);
}

function render(animate = false) {
  closeStaleFish();
  calc = makeCalc();
  state.renderedToday = calc.today;
  const view = $("#view");
  const html =
    state.tab === "calendar" ? renderCalendar(calc)
    : state.tab === "stats" ? renderStats(calc)
    : state.tab === "settings" ? renderSettings(calc)
    : renderHome(calc);
  patch(view, html, animate);
  if (state.tab === "home") maybeAskStartDate(calc);
  renderSheet(calc);
  document.querySelectorAll("#tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
}

/** 定时刷新：只更新会跳动的数字，不重建页面（避免打断正在操作的输入框和选择器）。 */
function tick() {
  calc = makeCalc();
  if (calc.today !== state.renderedToday) return render(); // 跨过 0 点
  if (state.tab === "home") patch($("#view"), renderHome(calc), false);
  document.querySelectorAll("[data-live]").forEach((el) => {
    const v = calc.monthEarnings(Number(el.dataset.ym));
    const text = el.dataset.live === "month" ? money(v) : Fmt.money(v);
    if (el.textContent !== text) el.textContent = text;
  });
}

let timer = 0;
function schedule() {
  clearTimeout(timer);
  if (document.hidden) return;
  const now = new Date();
  const mode = activeFish() ? "每秒" : role().settings.updateMode; // 摸鱼计时中按秒走
  const wait = nextFire(mode, now) - now;
  timer = setTimeout(() => {
    tick();
    schedule();
  }, Math.max(20, wait));
}

function setTab(tab) {
  if (tab === state.tab) return;
  state.tab = tab;
  state.editing = null;
  $("#view").scrollTop = 0;
  render(true);
}

// ───────────────────────── 交互 ─────────────────────────

const clickActions = {
  tab: (el) => setTab(el.dataset.tab),
  fish(el) {
    const kind = el.dataset.kind;
    const now = Date.now();
    const cur = activeFish();
    updateActive((r) => {
      const fish = { ...(r.ledger.fish ?? {}) };
      // 先结束正在进行的那条
      for (const [k, list] of Object.entries(fish)) {
        if (list.some((f) => f.end == null)) fish[k] = list.map((f) => (f.end == null ? { ...f, end: now } : f));
      }
      // 再点同一个 = 结束；点别的 = 换成那一项
      if (cur?.kind !== kind) {
        const today = localNow().today;
        fish[today] = [...(fish[today] ?? []), { id: uuid(), kind, start: now, end: null }];
      }
      return { ...r, ledger: { ...r.ledger, fish } };
    });
    schedule();
  },
  fishStop() {
    const now = Date.now();
    updateActive((r) => {
      const fish = {};
      for (const [k, list] of Object.entries(r.ledger.fish ?? {})) fish[k] = list.map((f) => (f.end == null ? { ...f, end: now } : f));
      return { ...r, ledger: { ...r.ledger, fish } };
    });
    schedule();
  },
  fishDel(el) {
    updateActive((r) => {
      const fish = {};
      for (const [k, list] of Object.entries(r.ledger.fish ?? {})) {
        const rest = list.filter((f) => f.id !== el.dataset.id);
        if (rest.length) fish[k] = rest;
      }
      return { ...r, ledger: { ...r.ledger, fish } };
    });
    toast("已删除");
  },
  dismissTip: () => { localStorage.setItem(TIP_KEY, "1"); render(); },
  applyUpdate: () => state.updateReady?.postMessage("skipWaiting"),

  calPrev: () => { state.calYm = (state.calYm ?? calc.periodOf(calc.today)) - 1; render(true); },
  calNext: () => { state.calYm = (state.calYm ?? calc.periodOf(calc.today)) + 1; render(true); },
  statsPrev: () => { state.statsYm = (state.statsYm ?? calc.periodOf(calc.today)) - 1; render(true); },
  statsNext: () => { state.statsYm = (state.statsYm ?? calc.periodOf(calc.today)) + 1; render(true); },

  editDay: (el) => { state.editing = el.dataset.date; renderSheet(calc); },
  closeSheet: () => { state.editing = null; renderSheet(calc); },
  overlay: (el, e) => { if (e.target === el) clickActions.closeSheet(); },

  leaveHalf: (el) => updateRecord(state.editing, (r) => ({ ...r, leave: { ...r.leave, half: el.dataset.i === "1" } })),
  leaveDeduct: (el) => updateRecord(state.editing, (r) => ({ ...r, leave: { ...r.leave, deduct: el.dataset.i === "0" } })),
  otPaid: (el) => updateRecord(state.editing, (r) => ({ ...r, overtime: { ...r.overtime, paid: el.dataset.i === "0" } })),
  otMult: (el) => updateRecord(state.editing, (r) => ({ ...r, overtime: { ...r.overtime, multiplier: [1, 1.5, 2, 3][Number(el.dataset.i)] } })),
  otHours: (el) =>
    updateRecord(state.editing, (r) => ({
      ...r,
      overtime: { ...r.overtime, hours: Math.min(24, Math.max(0.5, r.overtime.hours + Number(el.dataset.d))) },
    })),

  switchRole: (el) => switchRole(el.dataset.id),
  async addRole() {
    const res = await dialog({
      title: "添加角色",
      input: { placeholder: "角色名称，例如：兼职 A" },
      buttons: [{ label: "取消", value: false, style: "cancel" }, { label: "创建", value: true, style: "primary" }],
    });
    if (!res.value) return;
    const r = newRole(res.text.trim().slice(0, 20) || "新角色");
    // 新建后直接切换过去，避免误改到旧角色
    commit({ ...state.data, roles: [...state.data.roles, r], activeRoleId: r.id });
    toast(`已切换到「${r.name}」`);
  },
  async renameRole(el) {
    const target = state.data.roles.find((r) => r.id === el.dataset.id);
    if (!target) return;
    const res = await dialog({
      title: "改名",
      input: { value: target.name, placeholder: "角色名称" },
      buttons: [{ label: "取消", value: false, style: "cancel" }, { label: "保存", value: true, style: "primary" }],
    });
    const name = res.text.trim().slice(0, 20);
    if (!res.value || !name) return;
    commit({ ...state.data, roles: state.data.roles.map((r) => (r.id === target.id ? { ...r, name } : r)) });
  },
  async deleteRole(el) {
    const d = state.data;
    const target = d.roles.find((r) => r.id === el.dataset.id);
    if (!target || target.isPrimary || d.roles.length <= 1) return;
    const ok = await dialog({
      title: `删除角色「${target.name}」？`,
      message: "该角色下的所有记账数据都会被永久删除，且无法恢复。建议先在下方导出备份。",
      buttons: [{ label: "取消", value: false, style: "cancel" }, { label: "删除", value: true, style: "danger" }],
    });
    if (!ok) return;
    const rest = state.data.roles.filter((r) => r.id !== target.id);
    commit({ roles: rest, activeRoleId: state.data.activeRoleId === target.id ? rest[0].id : state.data.activeRoleId });
  },

  mode: (el) => { setSettings({ updateMode: el.dataset.mode }); schedule(); },
  delSeg: (el) => setSettings({ segments: role().settings.segments.filter((s) => s.id !== el.dataset.id) }),
  addSeg() {
    const segs = role().settings.segments;
    const valid = segs.filter(segmentValid);
    const lastEnd = valid.length ? Math.max(...valid.map((s) => s.end)) : null;
    const seg =
      lastEnd == null ? { id: uuid(), start: 540, end: 1080 }
      : lastEnd <= 1440 - 60 ? { id: uuid(), start: lastEnd, end: Math.min(lastEnd + 120, 1440) }
      : { id: uuid(), start: 540, end: 720 };
    setSettings({ segments: [...segs, seg] });
  },

  export: exportBackup,
  import: () => $("#import-file").click(),
};

const changeActions = {
  switchRole: (el) => switchRole(el.value),
  workday: () => toggleWorkday(state.editing),
  leaveOn: (el) => updateRecord(state.editing, (r) => ({ ...r, leave: el.checked ? newLeave() : null })),
  otOn: (el) => updateRecord(state.editing, (r) => ({ ...r, overtime: el.checked ? newOvertime() : null })),
  cycleDay: (el) => setSettings({ cycleStartDay: Cycle.normalize(el.value) }),
  startDate: (el) => {
    if (D.isValid(el.value)) setLedger({ startDate: el.value });
    else render(); // iOS 上点“清除”会得到空值：恢复显示原日期
  },
  segTime(el) {
    const segs = role().settings.segments;
    const seg = segs.find((s) => s.id === el.dataset.id);
    if (!seg || !/^\d{2}:\d{2}$/.test(el.value)) return render();
    const [h, m] = el.value.split(":").map(Number);
    const mins = h * 60 + m;
    const updated = el.dataset.which === "start" ? { ...seg, start: mins } : { ...seg, end: mins === 1439 && seg.end === 1440 ? 1440 : mins };
    if (!segmentValid(updated)) {
      toast("结束时间必须晚于开始时间");
      return render();
    }
    setSettings({ segments: segs.map((s) => (s.id === seg.id ? updated : s)) });
  },
};

const inputActions = {
  leaveNote: (el) => updateRecord(state.editing, (r) => ({ ...r, leave: { ...r.leave, note: el.value } }), false),
  otNote: (el) => updateRecord(state.editing, (r) => ({ ...r, overtime: { ...r.overtime, note: el.value } }), false),
  salary(el) {
    const err = $("#salary-err");
    if (!SALARY_PATTERN.test(el.value)) {
      // 拒绝不合法输入：回退到上一次的合法值
      el.value = el.dataset.last ?? salaryText(role().settings.monthlySalary);
      return;
    }
    el.dataset.last = el.value;
    const v = parseFloat(el.value);
    const ok = Number.isFinite(v);
    el.classList.toggle("invalid", !ok);
    err.hidden = ok;
    if (!ok) return;
    setSettings({ monthlySalary: v }, false);
    calc = makeCalc();
    $("#s-hourly").textContent = money(calc.hourlyIncome(calc.periodOf(calc.today)));
  },
};

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const fn = clickActions[el.dataset.action];
  if (fn) fn(el, e);
});
document.addEventListener("change", (e) => {
  const fn = changeActions[e.target.dataset?.change];
  if (fn) fn(e.target);
});
// iOS Safari 只有在页面监听了 touchstart 时才会显示 :active 按下效果
document.addEventListener("touchstart", () => {}, { passive: true });
document.addEventListener("input", (e) => {
  const fn = inputActions[e.target.dataset?.input];
  if (fn) fn(e.target);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.editing && !$("#dialog-root").firstElementChild) clickActions.closeSheet();
});

// ───────────────────────── 备份 ─────────────────────────

async function exportBackup() {
  const t = new Date();
  const stamp = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, "0")}${String(t.getDate()).padStart(2, "0")}`;
  const name = `今天挣了多少钱-备份-${stamp}.json`;
  const text = encode(state.data);
  const file = new File([text], name, { type: "application/json" });
  // iPhone：弹出系统分享面板，可以“存储到文件”、发到微信或 AirDrop 到电脑
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      toast("备份已导出");
    } catch (e) {
      if (e?.name !== "AbortError") toast(`导出失败：${e?.message ?? e}`);
    }
    return;
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast("备份已导出");
}

$("#import-file").addEventListener("change", async (e) => {
  const input = e.target;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  let text;
  try {
    text = await f.text();
  } catch (err) {
    return toast(`读取失败：${err?.message ?? err}`);
  }
  let data;
  try {
    data = decode(text);
  } catch (err) {
    return toast(err.message);
  }
  const ok = await dialog({
    title: "导入备份？",
    message: "导入会覆盖当前所有角色和记账数据，且无法恢复。确定继续吗？",
    buttons: [{ label: "取消", value: false, style: "cancel" }, { label: "覆盖导入", value: true, style: "danger" }],
  });
  if (!ok) return;
  state.editing = null;
  state.calYm = state.statsYm = null;
  commit(data);
  schedule();
  toast("导入成功");
});

// ───────────────────────── 生命周期 ─────────────────────────

// 回到前台：立即按系统时间重算（锁屏、切后台期间计时器会被系统暂停）
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return clearTimeout(timer);
  render();
  schedule();
  swRegistration?.update().catch(() => {});
});
window.addEventListener("pageshow", (e) => { if (e.persisted) { render(); schedule(); } });

// 其他标签页改了数据（比如电脑上同时开着两个窗口）时同步
window.addEventListener("storage", (e) => {
  if (e.key !== STORAGE_KEY || e.newValue == null) return;
  try {
    state.data = decode(e.newValue);
    render();
    schedule();
  } catch {}
});

// 状态栏颜色跟随浅色 / 深色模式，和页面背景保持一致
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const syncThemeColor = () => $("#theme-color").setAttribute("content", darkQuery.matches ? "#111114" : "#ffffff");
syncThemeColor();
darkQuery.addEventListener?.("change", syncThemeColor);

// 尽量让浏览器不要自动清理本地数据
navigator.storage?.persist?.().catch(() => {});

// 离线缓存 + 新版本提示
let swRegistration = null;
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./sw.js").then((reg) => {
    swRegistration = reg;
    const offer = (sw) => {
      if (!sw || !navigator.serviceWorker.controller) return; // 首次安装不提示
      state.updateReady = sw;
      if (state.tab === "home") render();
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const sw = reg.installing;
      sw?.addEventListener("statechange", () => { if (sw.state === "installed") offer(sw); });
    });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloaded || !state.updateReady) return;
    reloaded = true;
    location.reload();
  });
}

render();
schedule();
