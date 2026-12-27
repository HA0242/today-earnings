// 今天挣了多少钱 · 网页版核心逻辑（纯计算，不依赖浏览器，可在 Node 里测试）。
// 与安卓版 core/Models.kt、core/Earnings.kt 一一对应。
//
// 约定：
// - 日期（date）用 ISO 字符串 "yyyy-MM-dd"，可以直接用 < > 比较。
// - 月份（ym）用整数：year * 12 + (month - 1)，加减月份直接加减整数。

// ───────────────────────── 日期工具 ─────────────────────────

const pad2 = (n) => String(n).padStart(2, "0");

function toUTC(date) {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms) {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

export const D = {
  of: (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`,
  year: (date) => Number(date.slice(0, 4)),
  month: (date) => Number(date.slice(5, 7)),
  day: (date) => Number(date.slice(8, 10)),
  addDays: (date, n) => fromUTC(toUTC(date) + n * 86400000),
  daysBetween: (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000),
  /** 1 = 周一 … 7 = 周日 */
  dow: (date) => ((new Date(toUTC(date)).getUTCDay() + 6) % 7) + 1,
  isValid: (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUTC(toUTC(s)) === s,
};

export const YM = {
  of: (y, m) => y * 12 + (m - 1),
  fromDate: (date) => D.year(date) * 12 + D.month(date) - 1,
  year: (ym) => Math.floor(ym / 12),
  month: (ym) => (ym % 12) + 1,
  key: (ym) => `${String(YM.year(ym)).padStart(4, "0")}-${pad2(YM.month(ym))}`,
  length: (ym) => new Date(Date.UTC(YM.year(ym), YM.month(ym), 0)).getUTCDate(),
  atDay: (ym, d) => D.of(YM.year(ym), YM.month(ym), d),
  title: (ym) => `${YM.year(ym)}年${YM.month(ym)}月`,
  /** 默认工作日模板：周一至周五，不含法定节假日与调休。 */
  defaultWorkdays(ym) {
    const out = [];
    for (let d = 1; d <= YM.length(ym); d++) if (D.dow(YM.atDay(ym, d)) <= 5) out.push(d);
    return out;
  },
};

/** 时间戳在 today 这一天里的秒数：早于今天记 0，晚于今天记 86400。 */
export function secOfDay(ms, today) {
  const { today: d, nowSec } = localNow(new Date(ms));
  return d < today ? 0 : d > today ? 86400 : nowSec;
}

/** 本地时间的“今天”和“距 0 点秒数（带小数）”。 */
export function localNow(t = new Date()) {
  return {
    today: D.of(t.getFullYear(), t.getMonth() + 1, t.getDate()),
    nowSec: t.getHours() * 3600 + t.getMinutes() * 60 + t.getSeconds() + t.getMilliseconds() / 1000,
  };
}

// ───────────────────────── 刷新频率 ─────────────────────────

export const UPDATE_MODES = [
  { label: "每秒", description: "每秒跳" },
  { label: "每分", description: "每分钟跳" },
  { label: "整点", description: "每小时整点跳" },
];

export const normalizeMode = (label) => (UPDATE_MODES.some((m) => m.label === label) ? label : "每秒");

/** 下一次触发时刻：对齐到下一个整秒 / 整分 / 整点。 */
export function nextFire(mode, now) {
  const t = new Date(now);
  t.setMilliseconds(0);
  if (mode === "每秒") t.setSeconds(t.getSeconds() + 1);
  else if (mode === "每分") t.setSeconds(0), t.setMinutes(t.getMinutes() + 1);
  else t.setSeconds(0), t.setMinutes(0), t.setHours(t.getHours() + 1);
  return t;
}

// ───────────────────────── 数据模型 ─────────────────────────

export const uuid = () =>
  globalThis.crypto?.randomUUID?.() ??
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });

/** 上班时间段（分钟数从 0 点起算）：要求 0 <= start < end <= 1440，不支持夜班。 */
export const segmentValid = (s) =>
  Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.start < 1440 && s.end >= 1 && s.end <= 1440 && s.end > s.start;

export const defaultSegments = () => [
  { id: uuid(), start: 9 * 60, end: 12 * 60 },
  { id: uuid(), start: 13 * 60, end: 18 * 60 },
];

export const defaultSettings = () => ({
  monthlySalary: 10000,
  segments: defaultSegments(),
  updateMode: "每秒",
  cycleStartDay: 1,
});

export const newLeave = () => ({ deduct: true, half: false, note: "" });
export const newOvertime = () => ({ paid: true, hours: 2, multiplier: 1, note: "" });
export const leaveFactor = (lv) => (lv.half ? 0.5 : 1);

export function newRole(name, isPrimary = false) {
  return {
    id: uuid(),
    name,
    isPrimary,
    settings: defaultSettings(),
    // startDate：早于它的日子不计入“已挣”；plans："yyyy-MM" → 上班日期数组；records："yyyy-MM-dd" → {leave, overtime}
    // fish："yyyy-MM-dd" → 摸鱼记录 [{id, kind, start, end}]，start/end 为毫秒时间戳，end 为 null 表示正在计时
    ledger: { startDate: null, plans: {}, records: {}, fish: {} },
  };
}

export function initialData() {
  const r = newRole("主账户", true);
  return { roles: [r], activeRoleId: r.id };
}

export const activeRole = (data) => data.roles.find((r) => r.id === data.activeRoleId) ?? data.roles[0];

/** 保证：至少 1 个角色；有且只有 1 个主账户；当前角色存在。 */
export function normalized(data) {
  let roles = data.roles ?? [];
  if (roles.length === 0) roles = [newRole("主账户", true)];
  const primaries = roles.filter((r) => r.isPrimary);
  if (primaries.length === 0) roles = roles.map((r, i) => ({ ...r, isPrimary: i === 0 }));
  else if (primaries.length > 1) roles = roles.map((r) => ({ ...r, isPrimary: r.id === primaries[0].id }));
  const active = roles.some((r) => r.id === data.activeRoleId) ? data.activeRoleId : roles[0].id;
  return { roles, activeRoleId: active };
}

// ───────────────────────── 计费周期 ─────────────────────────

/** 计费周期按“结束日所在月”命名：起算日 25 时，10/25 ~ 11/24 = “11 月”。起算日 1 = 自然月。 */
export const Cycle = {
  normalize: (d) => Math.min(28, Math.max(1, Math.round(Number(d) || 1))),
  start(ym, startDay) {
    const d = Cycle.normalize(startDay);
    return d === 1 ? YM.atDay(ym, 1) : YM.atDay(ym - 1, d);
  },
  end: (ym, startDay) => D.addDays(Cycle.start(ym + 1, startDay), -1),
  periodOf(date, startDay) {
    const d = Cycle.normalize(startDay);
    const ym = YM.fromDate(date);
    return d > 1 && D.day(date) >= d ? ym + 1 : ym;
  },
  dates(ym, startDay) {
    const s = Cycle.start(ym, startDay);
    const n = D.daysBetween(s, Cycle.end(ym, startDay)) + 1;
    return Array.from({ length: n }, (_, i) => D.addDays(s, i));
  },
  /** 例如 "10/25 – 11/24"；自然月返回 null。 */
  rangeText(ym, startDay) {
    if (Cycle.normalize(startDay) === 1) return null;
    const s = Cycle.start(ym, startDay), e = Cycle.end(ym, startDay);
    return `${D.month(s)}/${D.day(s)} – ${D.month(e)}/${D.day(e)}`;
  },
};

// ───────────────────────── 单日时间段 ─────────────────────────

export const Phase = {
  NO_WORK: "NO_WORK",
  BEFORE_WORK: "BEFORE_WORK",
  WORKING: "WORKING",
  RESTING: "RESTING",
  AFTER_WORK: "AFTER_WORK",
  DAY_OFF: "DAY_OFF",
};

export const DayTime = {
  /** 排序并合并重叠 / 首尾相接的时间段（单位：秒）；不合法的时间段被忽略。 */
  mergedIntervals(segments) {
    const raw = segments.filter(segmentValid).map((s) => [s.start * 60, s.end * 60]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const iv of raw) {
      const last = out[out.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
      else out.push([...iv]);
    }
    return out;
  },
  workSeconds: (segments) => DayTime.mergedIntervals(segments).reduce((s, [a, b]) => s + b - a, 0),
  elapsedWorkSeconds: (segments, nowSec) =>
    DayTime.mergedIntervals(segments).reduce((s, [a, b]) => s + (nowSec <= a ? 0 : Math.min(nowSec, b) - a), 0),
  phase(segments, nowSec) {
    const ivs = DayTime.mergedIntervals(segments);
    if (ivs.length === 0) return Phase.NO_WORK;
    if (nowSec < ivs[0][0]) return Phase.BEFORE_WORK;
    if (nowSec >= ivs[ivs.length - 1][1]) return Phase.AFTER_WORK;
    return ivs.some(([a, b]) => a <= nowSec && nowSec < b) ? Phase.WORKING : Phase.RESTING;
  },
  /** 上班中 = 距下班；休息中 = 距下一段开始；上班前 = 距第一段开始。 */
  remainingSeconds(segments, nowSec) {
    const ivs = DayTime.mergedIntervals(segments);
    switch (DayTime.phase(segments, nowSec)) {
      case Phase.WORKING: return Math.max(0, ivs[ivs.length - 1][1] - nowSec);
      case Phase.RESTING: { const n = ivs.find(([a]) => nowSec < a); return n ? n[0] - nowSec : 0; }
      case Phase.BEFORE_WORK: return ivs[0][0] - nowSec;
      default: return 0;
    }
  },
};

// ───────────────────────── 收入计算 ─────────────────────────

/**
 * 某一时刻的完整收入计算。金额都由“当前时间 + 设置 + 记账数据”即时算出，不存累计值，
 * 所以关掉 App、锁屏后再打开金额依然正确。
 */
export class EarningsCalc {
  constructor(settings, ledger, today, nowSec) {
    this.settings = settings;
    this.ledger = ledger;
    this.today = today;
    this.nowSec = nowSec;
    this.startDay = Cycle.normalize(settings.cycleStartDay);
    this.todayMonth = Cycle.periodOf(today, this.startDay);
    this.workSeconds = DayTime.workSeconds(settings.segments);
    this._wd = new Map();
    this._count = new Map();
  }

  // ── 工作日（按自然月存储，与计费周期无关） ──
  workdays(ym) {
    let s = this._wd.get(ym);
    if (!s) this._wd.set(ym, (s = new Set(this.ledger.plans[YM.key(ym)] ?? YM.defaultWorkdays(ym))));
    return s;
  }
  isWorkday(date) { return this.workdays(YM.fromDate(date)).has(D.day(date)); }

  // ── 计费周期（ym = 结束日所在月） ──
  periodOf(date) { return Cycle.periodOf(date, this.startDay); }
  periodDates(ym) { return Cycle.dates(ym, this.startDay); }
  workdayCount(ym) {
    let c = this._count.get(ym);
    if (c === undefined) this._count.set(ym, (c = this.periodDates(ym).filter((d) => this.isWorkday(d)).length));
    return c;
  }

  // ── 速率 ──
  dailyIncome(ym) { const c = this.workdayCount(ym); return c > 0 ? this.settings.monthlySalary / c : 0; }
  hourlyIncome(ym) { const h = this.workSeconds / 3600; return h > 0 ? this.dailyIncome(ym) / h : 0; }
  perSecondIncome(ym) { return this.hourlyIncome(ym) / 3600; }

  // ── 今天的状态 ──
  get todayIsWorkday() { return this.isWorkday(this.today); }
  get todayRecord() { return this.ledger.records[this.today] ?? null; }
  get elapsedWorkSeconds() { return DayTime.elapsedWorkSeconds(this.settings.segments, this.nowSec); }
  get remainingSeconds() { return DayTime.remainingSeconds(this.settings.segments, this.nowSec); }
  get progress() { return this.workSeconds > 0 ? this.elapsedWorkSeconds / this.workSeconds : 0; }
  get todayProgress() { return this.todayIsWorkday ? this.progress : 0; }
  get phase() { return this.todayIsWorkday ? DayTime.phase(this.settings.segments, this.nowSec) : Phase.DAY_OFF; }
  /** 今天按时间累计的基础收入（未考虑请假）。 */
  get earnedTodayRaw() { return this.perSecondIncome(this.todayMonth) * this.elapsedWorkSeconds; }

  // ── 单日收入 ──
  beforeStart(date) { const s = this.ledger.startDate; return !!s && date < s; }

  /**
   * 单日基础收入：未来、休息日、早于起算日 = 0；扣钱整天假 = 0；
   * 扣钱半天假 = 最多日薪一半；其余：今天 = 实时累计，过去 = 整天日薪。
   */
  dayBase(date) {
    if (date > this.today || this.beforeStart(date)) return 0;
    if (!this.isWorkday(date)) return 0;
    const daily = this.dailyIncome(this.periodOf(date));
    const isToday = date === this.today;
    const leave = this.ledger.records[date]?.leave;
    if (leave && leave.deduct) {
      if (!leave.half) return 0;
      const cap = daily * 0.5;
      return isToday ? Math.min(this.earnedTodayRaw, cap) : cap;
    }
    return isToday ? this.earnedTodayRaw : daily;
  }

  /** 加班费 = 时薪 × 小时 × 倍率；只有“加钱”才有，休息日加班也计。 */
  overtimeFee(date) {
    if (this.beforeStart(date)) return 0;
    const ot = this.ledger.records[date]?.overtime;
    if (!ot || !ot.paid) return 0;
    return this.hourlyIncome(this.periodOf(date)) * ot.hours * ot.multiplier;
  }

  dayEarned(date) { return this.dayBase(date) + this.overtimeFee(date); }
  get displayEarnedToday() { return this.dayEarned(this.today); }

  // ── 摸鱼 ──

  /**
   * 今天 [startMs, endMs] 这段摸鱼赚了多少：只算落在上班时间段里的秒数 × 每秒收入。
   * 休息日、扣钱的整天假 = 0（本来就没在挣钱）。
   */
  fishSeconds(startMs, endMs) {
    const a = secOfDay(startMs, this.today), b = secOfDay(endMs, this.today);
    if (b <= a) return 0;
    const seg = this.settings.segments;
    return Math.max(0, DayTime.elapsedWorkSeconds(seg, b) - DayTime.elapsedWorkSeconds(seg, a));
  }

  get fishPaid() {
    if (!this.todayIsWorkday) return false;
    const lv = this.todayRecord?.leave;
    return !(lv && lv.deduct && !lv.half);
  }

  fishEarned(startMs, endMs) {
    return this.fishPaid ? this.perSecondIncome(this.todayMonth) * this.fishSeconds(startMs, endMs) : 0;
  }

  // ── 月度 ──
  monthEarnings(ym) { return this.periodDates(ym).reduce((s, d) => s + this.dayEarned(d), 0); }

  monthRecords(ym) {
    return this.periodDates(ym).filter((d) => this.ledger.records[d]).map((d) => [d, this.ledger.records[d]]);
  }

  elapsedWorkdays(ym) { return this.periodDates(ym).filter((d) => d <= this.today && this.isWorkday(d)).length; }

  /** 一条记录对当期收入的净影响：扣钱请假为负（仅工作日），加钱加班为正。 */
  recordImpact(date) {
    if (this.beforeStart(date)) return 0;
    const leave = this.ledger.records[date]?.leave;
    let delta = 0;
    if (leave && leave.deduct && this.isWorkday(date)) delta -= this.dailyIncome(this.periodOf(date)) * leaveFactor(leave);
    return delta + this.overtimeFee(date);
  }

  monthSummary(ym) {
    const dates = this.periodDates(ym);
    const daily = this.dailyIncome(ym);
    const s = {
      workdays: dates.filter((d) => this.isWorkday(d)).length,
      expectedMonth: daily * dates.filter((d) => this.isWorkday(d) && !this.beforeStart(d)).length,
      leaveDeduction: 0, overtimeFee: 0, leaveDays: 0, leaveDeductDays: 0, overtimeHours: 0,
    };
    for (const date of dates) {
      if (this.beforeStart(date)) continue;
      const rec = this.ledger.records[date];
      if (!rec) continue;
      if (rec.leave && this.isWorkday(date)) {
        const f = leaveFactor(rec.leave);
        s.leaveDays += f;
        if (rec.leave.deduct) {
          s.leaveDeductDays += f;
          s.leaveDeduction += daily * f;
          s.expectedMonth -= daily * f;
        }
      }
      if (rec.overtime) {
        s.overtimeHours += rec.overtime.hours;
        if (rec.overtime.paid) {
          const fee = this.overtimeFee(date);
          s.overtimeFee += fee;
          s.expectedMonth += fee;
        }
      }
    }
    return s;
  }
}

// ───────────────────────── 展示格式 ─────────────────────────

const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

export const Fmt = {
  money: (v, fraction = 2) =>
    (Number.isFinite(v) ? v : 0).toLocaleString("en-US", { minimumFractionDigits: fraction, maximumFractionDigits: fraction }),
  time: (sec) => `${pad2(Math.floor(sec / 3600))}:${pad2(Math.floor((sec % 3600) / 60))}`,
  minutesText: (m) => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`,
  duration(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h} 小时 ${m} 分` : m > 0 ? `${m} 分钟` : "不到 1 分钟";
  },
  durationMinutes(minutes) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return h > 0 && m > 0 ? `${h} 小时 ${m} 分` : h > 0 ? `${h} 小时` : `${m} 分钟`;
  },
  weekday: (date) => WEEKDAYS[D.dow(date) - 1],
  hours: (h) => h.toFixed(1),
  days: (d) => (d % 1 === 0 ? String(d) : d.toFixed(1)),
};

// ───────────────────────── 备份编解码 ─────────────────────────
// 与安卓版 AppDataCodec 格式一致（version 1），两边的备份文件可以互相导入。

export const CODEC_VERSION = 1;

export function encode(data) {
  const roles = data.roles.map((r) => {
    const records = {};
    for (const [k, rec] of Object.entries(r.ledger.records)) {
      const o = {};
      if (rec.leave) o.leave = { deduct: rec.leave.deduct, half: rec.leave.half, note: rec.leave.note };
      if (rec.overtime) o.overtime = { paid: rec.overtime.paid, hours: rec.overtime.hours, multiplier: rec.overtime.multiplier, note: rec.overtime.note };
      records[k] = o;
    }
    const plans = {};
    for (const [k, days] of Object.entries(r.ledger.plans)) plans[k] = [...days].sort((a, b) => a - b);
    const ledger = { plans, records };
    if (r.ledger.startDate) ledger.startDate = r.ledger.startDate;
    const fish = {};
    for (const [k, list] of Object.entries(r.ledger.fish ?? {})) {
      if (list.length) fish[k] = list.map((f) => ({ id: f.id, kind: f.kind, start: f.start, end: f.end }));
    }
    if (Object.keys(fish).length) ledger.fish = fish;
    return {
      id: r.id,
      name: r.name,
      isPrimary: r.isPrimary,
      settings: {
        monthlySalary: r.settings.monthlySalary,
        updateMode: r.settings.updateMode,
        cycleStartDay: r.settings.cycleStartDay,
        segments: r.settings.segments.map((s) => ({ id: s.id, start: s.start, end: s.end })),
      },
      ledger,
    };
  });
  return JSON.stringify({ app: "today-earnings", version: CODEC_VERSION, activeRoleId: data.activeRoleId, roles }, null, 2);
}

const bool = (v, def) => (typeof v === "boolean" ? v : def);
const num = (v, def) => (typeof v === "number" && Number.isFinite(v) ? v : def);
const str = (v, def = "") => (typeof v === "string" ? v : def);

/** 解析失败抛 Error，message 可以直接展示给用户。 */
export function decode(text) {
  let root;
  try { root = JSON.parse(text); } catch { throw new Error("不是有效的备份文件"); }
  if (!root || !Array.isArray(root.roles)) throw new Error("不是有效的备份文件");
  try {
    const roles = root.roles.map(decodeRole);
    if (roles.length === 0) throw new Error("备份文件里没有任何角色");
    return normalized({ roles, activeRoleId: str(root.activeRoleId, roles[0].id) });
  } catch (e) {
    throw new Error(e.message === "备份文件里没有任何角色" ? e.message : "不是有效的备份文件");
  }
}

function decodeRole(o) {
  if (!o || typeof o.id !== "string" || typeof o.settings !== "object" || !o.settings) throw new Error("bad role");
  const s = o.settings;
  const segments = (Array.isArray(s.segments) ? s.segments : [])
    .map((x) => ({ id: str(x?.id) || uuid(), start: x?.start, end: x?.end }))
    .filter(segmentValid);
  const salary = num(s.monthlySalary, 10000);
  const l = o.ledger && typeof o.ledger === "object" ? o.ledger : {};
  const plans = {};
  for (const [k, arr] of Object.entries(l.plans ?? {})) {
    if (/^\d{4}-\d{2}$/.test(k) && Array.isArray(arr)) plans[k] = [...new Set(arr.filter(Number.isInteger))].sort((a, b) => a - b);
  }
  const records = {};
  for (const [k, rec] of Object.entries(l.records ?? {})) {
    if (!D.isValid(k) || !rec) continue;
    const leave = rec.leave ? { deduct: bool(rec.leave.deduct, true), half: bool(rec.leave.half, false), note: str(rec.leave.note) } : null;
    const overtime = rec.overtime
      ? { paid: bool(rec.overtime.paid, true), hours: num(rec.overtime.hours, 2), multiplier: num(rec.overtime.multiplier, 1), note: str(rec.overtime.note) }
      : null;
    if (leave || overtime) records[k] = { leave, overtime };
  }
  const fish = {};
  for (const [k, list] of Object.entries(l.fish ?? {})) {
    if (!D.isValid(k) || !Array.isArray(list)) continue;
    const items = list
      .filter((f) => f && typeof f.kind === "string" && Number.isFinite(f.start) && (f.end === null || (Number.isFinite(f.end) && f.end >= f.start)))
      .map((f) => ({ id: str(f.id) || uuid(), kind: f.kind, start: f.start, end: f.end }));
    if (items.length) fish[k] = items;
  }
  return {
    id: o.id,
    name: str(o.name).trim() || "角色",
    isPrimary: bool(o.isPrimary, false),
    settings: {
      monthlySalary: salary < 0 ? 0 : salary,
      segments,
      updateMode: normalizeMode(s.updateMode),
      cycleStartDay: Cycle.normalize(num(s.cycleStartDay, 1)),
    },
    ledger: { startDate: D.isValid(l.startDate) ? l.startDate : null, plans, records, fish },
  };
}
