#!/usr/bin/env node
// Generate curated US economic-calendar ICS files for korea-econ-cal.
//
// Outputs:
//   data/fed.ics         FRED releases + FOMC + Beige Book + scheduled private indicators
//   data/fed_speech.ics  Federal Reserve speeches/testimony from federalreserve.gov
//   data/manifest.json   Adds/updates generated sources only when content changes
//
// FRED_API_KEY is optional for dry-runs and local development. In production,
// configure it as a GitHub Actions secret for complete FRED coverage.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const REPORT_DIR = path.join(ROOT, 'reports');
const FRED_API_KEY = process.env.FRED_API_KEY || process.env.VITE_FRED_API_KEY || '';
const FRED_API_BASE = 'https://api.stlouisfed.org/fred/';
const FED_CALENDAR_URL = 'https://www.federalreserve.gov/json/calendar.json';
const FETCH_TIMEOUT_MS = 15_000;
const UMICH_PORTAL = 'https://data.sca.isr.umich.edu';

const now = new Date();
const startDate = new Date(now);
startDate.setMonth(startDate.getMonth() - 13);
startDate.setHours(0, 0, 0, 0);
const endDate = new Date(now);
endDate.setDate(endDate.getDate() + 180);
endDate.setHours(23, 59, 59, 999);

const FOMC_MEETINGS = [
  { year: 2026, meeting: '1월',  decisionUtc: '2026-01-28T19:00:00Z', pressConf: false },
  { year: 2026, meeting: '3월',  decisionUtc: '2026-03-18T18:00:00Z', pressConf: true },
  { year: 2026, meeting: '4월',  decisionUtc: '2026-04-29T18:00:00Z', pressConf: false },
  { year: 2026, meeting: '6월',  decisionUtc: '2026-06-17T18:00:00Z', pressConf: true },
  { year: 2026, meeting: '7월',  decisionUtc: '2026-07-29T18:00:00Z', pressConf: false },
  { year: 2026, meeting: '9월',  decisionUtc: '2026-09-16T18:00:00Z', pressConf: true },
  { year: 2026, meeting: '10월', decisionUtc: '2026-10-28T18:00:00Z', pressConf: false },
  { year: 2026, meeting: '12월', decisionUtc: '2026-12-09T19:00:00Z', pressConf: true },
  { year: 2027, meeting: '1월',  decisionUtc: '2027-01-27T19:00:00Z', pressConf: false },
  { year: 2027, meeting: '3월',  decisionUtc: '2027-03-17T18:00:00Z', pressConf: true },
  { year: 2027, meeting: '4월',  decisionUtc: '2027-04-28T18:00:00Z', pressConf: false },
  { year: 2027, meeting: '6월',  decisionUtc: '2027-06-09T18:00:00Z', pressConf: true },
  { year: 2027, meeting: '7월',  decisionUtc: '2027-07-28T18:00:00Z', pressConf: false },
  { year: 2027, meeting: '9월',  decisionUtc: '2027-09-15T18:00:00Z', pressConf: true },
  { year: 2027, meeting: '10월', decisionUtc: '2027-10-27T18:00:00Z', pressConf: false },
  { year: 2027, meeting: '11월', decisionUtc: '2027-11-17T19:00:00Z', pressConf: true },
];

// 미시간대 소비자심리 공식 발표일 (데이터 월 → [예비, 확정]).
// 출처: data.sca.isr.umich.edu/survey-info.php의 "YYYY Release Dates" PDF.
// 규칙(마지막 금요일 등)으로는 못 맞춤 — 2026-10 대조 시 30건 중 19건 불일치.
// 실행 때마다 PDF를 다시 읽어 덮어쓰고, 이 상수는 사이트 장애 시 폴백.
// 여기에도 없는 달만 마지막 금요일 규칙으로 추정.
const UMICH_RELEASE_DATES = {
  '2026-01': ['2026-01-09', '2026-01-23'], '2026-02': ['2026-02-06', '2026-02-20'],
  '2026-03': ['2026-03-13', '2026-03-27'], '2026-04': ['2026-04-10', '2026-04-24'],
  '2026-05': ['2026-05-08', '2026-05-22'], '2026-06': ['2026-06-12', '2026-06-26'],
  '2026-07': ['2026-07-17', '2026-07-31'], '2026-08': ['2026-08-14', '2026-08-28'],
  '2026-09': ['2026-09-11', '2026-09-25'], '2026-10': ['2026-10-09', '2026-10-23'],
  '2026-11': ['2026-11-06', '2026-11-20'], '2026-12': ['2026-12-04', '2026-12-18'],
  '2027-01': ['2027-01-08', '2027-01-22'], '2027-02': ['2027-02-12', '2027-02-26'],
  '2027-03': ['2027-03-12', '2027-03-25'], '2027-04': ['2027-04-09', '2027-04-23'],
  '2027-05': ['2027-05-07', '2027-05-21'], '2027-06': ['2027-06-11', '2027-06-25'],
  '2027-07': ['2027-07-16', '2027-07-30'], '2027-08': ['2027-08-13', '2027-08-27'],
  '2027-09': ['2027-09-10', '2027-09-24'], '2027-10': ['2027-10-08', '2027-10-22'],
  '2027-11': ['2027-11-05', '2027-11-19'], '2027-12': ['2027-12-03', '2027-12-17'],
};

// CB 소비자신뢰지수 공식 발표일 예외 (YYYY-MM → 날짜). 기본 규칙은 매월 마지막 화요일이지만
// 연말 등 공휴일 주간에는 CB가 앞당겨 발표함. 출처: conference-board.org/topics/consumer-confidence
// 의 "next release" 안내 (2026-12-22 확인, FF 피드와 교차 일치 — 12-29 생성이 FF mismatch로
// 발행을 막았던 원인). 여기 없는 달은 마지막 화요일 규칙으로 계산.
const CB_CONF_RELEASE_DATES = {
  '2026-12': '2026-12-22',
};

// BLS 공식 발표일 폴백 (FRED release_id → 'YYYY-MM-DD' 목록). FRED는 익년 일정을 연초에야
// 올려서(2026-12-31 확인: 2027년 NFP·CPI·PPI·JOLTS·수출입물가 전부 0건) 연말~연초 윈도우에
// 구멍이 생김. 해당 release·월에 FRED 날짜가 없을 때만 보충하므로 FRED가 올라오면 자동으로
// 비켜남. 출처: bls.gov/schedule/news_release/{empsit,cpi,ppi,jolts,ximpim}.htm (2026-12-31
// 원본 확인). JOLTS는 발표가 월 2회이거나 없는 달도 있음(4·7·9월 없음 — BLS 공식 그대로).
// 매년 12월 BLS가 익년 일정을 게시하면 여기에 1년치를 추가할 것.
const BLS_RELEASE_DATES = {
  50: ['2027-01-08', '2027-02-05', '2027-03-05', '2027-04-02', '2027-05-07', '2027-06-04',
       '2027-07-02', '2027-08-06', '2027-09-03', '2027-10-08', '2027-11-05', '2027-12-03'],
  10: ['2027-01-13', '2027-02-11', '2027-03-10', '2027-04-13', '2027-05-12', '2027-06-10',
       '2027-07-14', '2027-08-11', '2027-09-14', '2027-10-14', '2027-11-10', '2027-12-10'],
  46: ['2027-01-14', '2027-02-12', '2027-03-12', '2027-04-14', '2027-05-13', '2027-06-11',
       '2027-07-15', '2027-08-10', '2027-09-10', '2027-10-15', '2027-11-12', '2027-12-15'],
  192: ['2027-01-05', '2027-02-02', '2027-03-09', '2027-03-30', '2027-05-04', '2027-06-02',
        '2027-06-29', '2027-08-03', '2027-08-31', '2027-10-05', '2027-11-02', '2027-12-01'],
  188: ['2027-01-15', '2027-02-17', '2027-03-17', '2027-04-16', '2027-05-14', '2027-06-16',
        '2027-07-16', '2027-08-13', '2027-09-17', '2027-10-19', '2027-11-16', '2027-12-16'],
};

// Census·BEA 공식 발표일 폴백 — BLS_RELEASE_DATES와 같은 방식(해당 release·월에 FRED가 없을
// 때만 보충). 출처(2026-12-31 원본 확인): census.gov의 retail/release_schedule.html,
// construction/soc/schedule.html, construction/c30/release.html, manufacturing/m3/release_schedule.html,
// foreign-trade/reference/release_schedule.html, 그리고 bea.gov/news/schedule/next-year.
// 95(M3)는 FRED와 동일하게 내구재 속보(8:30)+본보고서(10:00) 월 2건을 모두 수록.
// 달력 기준 2027년은 전 지표 공백 없음(2028년 초로 넘어가는 참조월만 TBD). 매년 12월 갱신.
const CENSUS_BEA_RELEASE_DATES = {
  9: ['2027-01-15', '2027-02-17', '2027-03-16', '2027-04-16', '2027-05-14', '2027-06-16',
      '2027-07-16', '2027-08-16', '2027-09-16', '2027-10-15', '2027-11-16', '2027-12-15'],
  27: ['2027-01-20', '2027-02-18', '2027-03-17', '2027-04-20', '2027-05-18', '2027-06-17',
       '2027-07-20', '2027-08-17', '2027-09-21', '2027-10-19', '2027-11-17', '2027-12-16'],
  51: ['2027-01-07', '2027-02-04', '2027-03-09', '2027-04-06', '2027-05-05', '2027-06-09',
       '2027-07-07', '2027-08-05', '2027-09-08', '2027-10-06', '2027-11-04', '2027-12-07'],
  53: ['2027-01-28', '2027-02-25', '2027-03-31', '2027-04-29', '2027-05-27', '2027-06-25',
       '2027-07-29', '2027-08-25', '2027-09-30', '2027-10-28', '2027-11-24', '2027-12-22'],
  54: ['2027-01-28', '2027-02-25', '2027-03-31', '2027-04-29', '2027-05-27', '2027-06-25',
       '2027-07-29', '2027-08-25', '2027-09-30', '2027-10-28', '2027-11-24', '2027-12-22'],
  95: ['2027-01-07', '2027-01-27', '2027-02-03', '2027-02-25', '2027-03-04', '2027-03-25',
       '2027-04-02', '2027-04-27', '2027-05-04', '2027-05-27', '2027-06-03', '2027-06-25',
       '2027-07-02', '2027-07-28', '2027-08-03', '2027-08-25', '2027-09-02', '2027-09-27',
       '2027-10-04', '2027-10-27', '2027-11-03', '2027-11-24', '2027-12-02', '2027-12-22'],
  97: ['2027-01-27', '2027-02-24', '2027-03-23', '2027-04-23', '2027-05-25', '2027-06-24',
       '2027-07-26', '2027-08-24', '2027-09-24', '2027-10-26', '2027-11-24', '2027-12-22'],
  229: ['2027-01-04', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-03', '2027-06-01',
        '2027-07-01', '2027-08-02', '2027-09-01', '2027-10-01', '2027-11-01', '2027-12-01'],
};

// 연준 G.17(산업생산) 공식 발표일 폴백 — 같은 방식. 2027년 12개월 전부 수록, 공백 없음.
// 출처: federalreserve.gov/releases/g17/release_dates.htm (2026-12-31 원본 확인).
const G17_RELEASE_DATES = {
  13: ['2027-01-15', '2027-02-17', '2027-03-15', '2027-04-15', '2027-05-17', '2027-06-16',
       '2027-07-16', '2027-08-17', '2027-09-16', '2027-10-18', '2027-11-17', '2027-12-16'],
};

const FRED_RELEASES = [
  { id: 9, name: 'Advance Monthly Sales for Retail and Food Services', title: '미국 소매판매', timeEt: '08:30' },
  { id: 10, name: 'Consumer Price Index', title: '미국 CPI', timeEt: '08:30' },
  { id: 13, name: 'G.17 Industrial Production and Capacity Utilization', title: '미국 산업생산', timeEt: '09:15' },
  { id: 27, name: 'New Residential Construction', title: '미국 주택착공', timeEt: '08:30' },
  { id: 46, name: 'Producer Price Index', title: '미국 PPI', timeEt: '08:30' },
  { id: 50, name: 'Employment Situation', title: '미국 고용지표 (NFP)', timeEt: '08:30' },
  { id: 51, name: 'U.S. International Trade in Goods and Services', title: '미국 무역수지', timeEt: '08:30' },
  { id: 53, name: 'Gross Domestic Product', title: '미국 GDP', timeEt: '08:30' },
  { id: 54, name: 'Personal Income and Outlays', title: '미국 PCE / 개인소득·지출', timeEt: '08:30' },
  { id: 95, name: "Manufacturer's Shipments, Inventories, and Orders (M3) Survey", title: '미국 제조업수주 / 내구재', timeEt: '08:30' },
  { id: 97, name: 'New Residential Sales', title: '미국 신규주택판매', timeEt: '10:00' },
  { id: 180, name: 'Unemployment Insurance Weekly Claims Report', title: '미국 주간실업수당청구', timeEt: '08:30' },
  { id: 188, name: 'U.S. Import and Export Price Indexes', title: '미국 수출입물가지수', timeEt: '08:30' },
  { id: 192, name: 'Job Openings and Labor Turnover Survey', title: '미국 JOLTS (구인이직)', timeEt: '10:00' },
  { id: 229, name: 'Construction Spending', title: '미국 건설지출', timeEt: '10:00' },
  { id: 291, name: 'Existing Home Sales', title: '미국 기존주택판매', timeEt: '10:00' },
];

const fmtKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtUtcStamp = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}${String(d.getUTCSeconds()).padStart(2, '0')}Z`;

function nthWeekday(year, month, n, weekday) {
  const d = new Date(year, month, 1);
  while (d.getDay() !== weekday) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + (n - 1) * 7);
  return d;
}

function isDstEt(year, monthIdx, day) {
  const dstStart = nthWeekday(year, 2, 2, 0);
  const dstEnd = nthWeekday(year, 10, 1, 0);
  const d = new Date(year, monthIdx, day);
  return d >= dstStart && d < dstEnd;
}

function etToKst(etDateStr, etHHMM) {
  const [yy, mm, dd] = etDateStr.split('-').map(Number);
  const [hh, mn] = etHHMM.split(':').map(Number);
  const offset = isDstEt(yy, mm - 1, dd) ? 4 : 5;
  const utc = new Date(Date.UTC(yy, mm - 1, dd, hh + offset, mn));
  const kst = new Date(utc.getTime() + 9 * 3600 * 1000);
  return {
    date: `${kst.getUTCFullYear()}-${String(kst.getUTCMonth() + 1).padStart(2, '0')}-${String(kst.getUTCDate()).padStart(2, '0')}`,
    time: `${String(kst.getUTCHours()).padStart(2, '0')}:${String(kst.getUTCMinutes()).padStart(2, '0')}`,
  };
}

function observedHoliday(actualDate) {
  const dow = actualDate.getDay();
  if (dow === 6) { const d = new Date(actualDate); d.setDate(d.getDate() - 1); return d; }
  if (dow === 0) { const d = new Date(actualDate); d.setDate(d.getDate() + 1); return d; }
  return actualDate;
}
function nthMondayOfMonth(year, monthIdx, n) {
  const d = new Date(year, monthIdx, 1);
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + (n - 1) * 7);
  return d;
}
function lastMondayOfMonth(year, monthIdx) {
  const d = new Date(year, monthIdx + 1, 0);
  while (d.getDay() !== 1) d.setDate(d.getDate() - 1);
  return d;
}
function nthThursdayOfMonth(year, monthIdx, n) {
  const d = new Date(year, monthIdx, 1);
  while (d.getDay() !== 4) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + (n - 1) * 7);
  return d;
}
function isUsFederalHoliday(date) {
  const y = date.getFullYear();
  const m = date.getMonth();
  const fixed = [[0, 1], [5, 19], [6, 4], [10, 11], [11, 25]];
  for (const [hM, hD] of fixed) {
    const obs = observedHoliday(new Date(y, hM, hD));
    if (obs.getMonth() === m && obs.getDate() === date.getDate()) return true;
  }
  if (m === 0 && date.getDate() === nthMondayOfMonth(y, 0, 3).getDate()) return true;
  if (m === 1 && date.getDate() === nthMondayOfMonth(y, 1, 3).getDate()) return true;
  if (m === 4 && date.getDate() === lastMondayOfMonth(y, 4).getDate()) return true;
  if (m === 8 && date.getDate() === nthMondayOfMonth(y, 8, 1).getDate()) return true;
  if (m === 9 && date.getDate() === nthMondayOfMonth(y, 9, 2).getDate()) return true;
  if (m === 10 && date.getDate() === nthThursdayOfMonth(y, 10, 4).getDate()) return true;
  return false;
}
function isUsBusinessDay(date) {
  const dow = date.getDay();
  if (dow === 0 || dow === 6) return false;
  return !isUsFederalHoliday(date);
}
function nthBusinessDayOfMonth(year, monthIdx, n) {
  const d = new Date(year, monthIdx, 1);
  let count = 0;
  while (true) {
    if (isUsBusinessDay(d)) {
      count++;
      if (count >= n) return new Date(d);
    }
    d.setDate(d.getDate() + 1);
    if (d.getMonth() !== monthIdx) return null;
  }
}
// ADP — 그 달 NFP 직전 수요일. 단 그 달 1번째 수요일보다 늦어지지는 않는다.
// NFP가 1~2일이면 ADP는 전월 말 수요일로 앞당겨지고(2026-10-02 NFP → 2026-09-30),
// 반대로 BLS 일정이 셧다운 등으로 크게 밀려도 ADP는 따라가지 않는다(1번째 수요일 유지).
// nfpDate가 없으면(FRED 미수집 월) 1번째 수요일로 폴백.
function adpReleaseDate(year, monthIdx, nfpDate) {
  const firstWed = new Date(year, monthIdx, 1);
  while (firstWed.getDay() !== 3) firstWed.setDate(firstWed.getDate() + 1);
  while (isUsFederalHoliday(firstWed) && firstWed.getMonth() === monthIdx) firstWed.setDate(firstWed.getDate() + 7);
  if (!nfpDate) return firstWed;
  const wed = new Date(nfpDate);
  do { wed.setDate(wed.getDate() - 1); } while (wed.getDay() !== 3);
  return wed < firstWed ? wed : firstWed;
}
function qraBorrowingEstDate(year, monthIdx) {
  if (![1, 4, 7, 10].includes(monthIdx)) return null;
  const wed = new Date(year, monthIdx, 1);
  while (wed.getDay() !== 3) wed.setDate(wed.getDate() + 1);
  const mon = new Date(wed); mon.setDate(wed.getDate() - 2);
  return mon;
}
function qraRefundingStmtDate(year, monthIdx) {
  if (![1, 4, 7, 10].includes(monthIdx)) return null;
  const d = new Date(year, monthIdx, 1);
  while (d.getDay() !== 3) d.setDate(d.getDate() + 1);
  return d;
}
function lastFridayOfMonth(year, monthIdx) {
  const d = new Date(year, monthIdx + 1, 0);
  while (d.getDay() !== 5) d.setDate(d.getDate() - 1);
  return d;
}
function lastTuesdayOfMonth(year, monthIdx) {
  const d = new Date(year, monthIdx + 1, 0);
  while (d.getDay() !== 2) d.setDate(d.getDate() - 1);
  return d;
}

function mapFredReleaseName(englishName) {
  if (englishName === 'FOMC Press Release') return null;
  if (/^State /i.test(englishName)) return null;
  const lower = englishName.toLowerCase();
  if (lower.includes('employment situation')) return '미국 고용지표 (NFP)';
  if (lower.includes('consumer price index')) return '미국 CPI';
  if (lower.includes('producer price index')) return '미국 PPI';
  if (lower === 'gross domestic product') return '미국 GDP';
  if (lower === 'advance monthly sales for retail and food services') return '미국 소매판매';
  if (lower.includes('industrial production')) return '미국 산업생산';
  if (lower.includes('personal income') || lower.includes('personal consumption')) return '미국 PCE / 개인소득·지출';
  if (lower.includes('jolts') || lower.includes('job openings')) return '미국 JOLTS (구인이직)';
  if (lower.includes('housing starts')) return '미국 주택착공';
  if (lower.includes('new residential sales') || lower.includes('new home sales')) return '미국 신규주택판매';
  if (lower.includes('existing home sales')) return '미국 기존주택판매';
  if (lower.includes('international trade') && lower.includes('goods')) return '미국 무역수지';
  if (lower === 'u.s. import and export price indexes') return '미국 수출입물가지수';
  if (lower.includes('durable goods')) return '미국 내구재주문';
  if (lower === 'unemployment insurance weekly claims report' || lower.includes('initial claims')) return '미국 주간실업수당청구';
  if (lower.includes('construction spending')) return '미국 건설지출';
  if (lower.includes('fomc') && lower.includes('minutes')) return 'FOMC 의사록';
  if (lower.includes('treasury international capital')) return 'TIC 자본유출입';
  return null;
}

function defaultFredReleaseTimeEt(englishName) {
  const lower = englishName.toLowerCase();
  if (lower.includes('fomc')) return '14:00';
  if (lower.includes('industrial production')) return '09:15';
  if (lower.includes('jolts') || lower.includes('job openings') ||
      lower.includes('new residential') || lower.includes('existing home') ||
      lower.includes('michigan') || lower.includes('consumer sentiment') ||
      lower.includes('consumer confidence') || lower.includes('construction spending') ||
      lower.includes('beige book')) return '10:00';
  if (lower.includes('treasury international capital')) return '16:00';
  return '08:30';
}

async function fetchWithTimeout(url, readBody, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'korea-econ-cal-data/0.1' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await readBody(res);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const data = await fetchWithTimeout(url, res => res.json());
      if (data?.error_code || data?.error_message) {
        throw new Error(`FRED ${data.error_code || 'error'}: ${data.error_message || 'unknown error'}`);
      }
      return data;
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await new Promise(resolve => setTimeout(resolve, 500 * 2 ** i));
    }
  }
  throw lastError;
}

async function fetchText(url, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchWithTimeout(url, res => res.text());
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await new Promise(resolve => setTimeout(resolve, 500 * 2 ** i));
    }
  }
  throw lastError;
}

// 미시간대 연간 Release Dates PDF → { 'YYYY-MM': [예비, 확정] }.
// PDF 본문은 FlateDecode 스트림 안의 평문 문자열이라 zlib로 풀어 정규식으로 읽는다.
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parseUmichReleasePdf(buf, year) {
  const raw = buf.toString('latin1');
  let text = '';
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const st = m.index + m[0].length;
    let body;
    try { body = zlib.inflateSync(buf.subarray(st, raw.indexOf('endstream', st))).toString('latin1'); } catch { continue; }
    for (const x of body.matchAll(/\((?:\\.|[^\\)])*\)/g)) text += x[0].slice(1, -1);
  }
  text = text.replace(/\s+/g, ' ');
  const M = MONTH_NAMES.join('|');
  const out = {};
  for (const [, relMonth, day, dataMonth, kind] of text.matchAll(new RegExp(`(${M}) (\\d{1,2})\\*? +(${M}) (Prelim|Final)`, 'g'))) {
    const key = `${year}-${String(MONTH_NAMES.indexOf(dataMonth) + 1).padStart(2, '0')}`;
    const date = fmtKey(new Date(year, MONTH_NAMES.indexOf(relMonth), +day));
    (out[key] ||= [null, null])[kind === 'Prelim' ? 0 : 1] = date;
  }
  return out;
}

async function fetchUmichReleaseDates() {
  const html = await fetchText(`${UMICH_PORTAL}/survey-info.php`);
  const docs = [...html.matchAll(/data-docname="(\d{4}) Release Dates"\s*href="(fetchdoc\.php\?docid=\d+)"/g)];
  if (docs.length === 0) throw new Error('Release Dates 링크를 찾지 못함 (포털 형식 변경?)');
  const dates = {};
  const years = [];
  for (const [, year, href] of docs) {
    const buf = Buffer.from(await fetchWithTimeout(`${UMICH_PORTAL}/${href}`, res => res.arrayBuffer()));
    const parsed = parseUmichReleasePdf(buf, +year);
    const complete = Object.values(parsed).filter(([p, f]) => p && f).length;
    years.push({ year: +year, months: complete });
    if (complete !== 12) continue; // 일부만 파싱되면 그 해는 버리고 상수 폴백
    Object.assign(dates, parsed);
  }
  return { dates, years };
}

async function fetchFredEvents() {
  if (!FRED_API_KEY) return { success: false, skipped: true, events: [], error: 'FRED_API_KEY missing' };

  const start = fmtKey(startDate);
  const end = fmtKey(endDate);
  const allRecords = [];
  const failures = [];

  for (const release of FRED_RELEASES) {
    const params = new URLSearchParams({
      api_key: FRED_API_KEY,
      release_id: String(release.id),
      realtime_start: start,
      realtime_end: end,
      include_release_dates_with_no_data: 'true',
      file_type: 'json',
      limit: '10000',
      sort_order: 'asc',
    });
    const url = `${FRED_API_BASE}release/dates?${params.toString()}`;
    try {
      const data = await fetchJson(url);
      const records = data.release_dates || [];
      allRecords.push(...records.map(record => ({
        ...record,
        release_id: record.release_id || release.id,
        release_name: record.release_name || release.name,
        releaseMeta: release,
      })));
    } catch (err) {
      failures.push({ releaseId: release.id, name: release.name, error: err.message });
    }
  }

  // FRED에 없는 release·월만 BLS·Census·BEA·연준 공식 일정으로 보충. id를 fred_* 와 같게 맞춰
  // FRED가 나중에 같은 날짜를 올려도 dedupe로 중복이 안 생기고, ADP가 fred_50_ id에서
  // NFP 날짜를 역산하는 것(nfpDatesByMonth)도 그대로 동작한다.
  // FRED가 올린 release·월은 보충 대신 공식 표와 교차검증한다: 완전 일치면 통과, FRED가 일부
  // 발표만 올린 달(월 2회 지표 등)은 빠진 발표만 보충, 날짜가 어긋나면 어느 쪽이 맞는지
  // 자동으로 정하지 않고 officialMismatches로 보고만 한다(FRED 이벤트는 그대로 방출됨 —
  // 사람이 기관 공식 페이지를 재확인해 표를 고치거나 FRED 반영을 기다릴 것).
  // FRED 전면 장애(0건) 판정은 보충 전 레코드 수로 해야 '쓰기 생략' 보호가 유지됨.
  const fredRecordCount = allRecords.length;
  const fredMonthDates = new Map();
  for (const r of allRecords) {
    const key = `${r.release_id}_${String(r.date).slice(0, 7)}`;
    if (!fredMonthDates.has(key)) fredMonthDates.set(key, new Set());
    fredMonthDates.get(key).add(String(r.date));
  }
  let officialFallbackCount = 0;
  let officialChecked = 0;
  const officialMismatches = [];
  const officialDates = { ...BLS_RELEASE_DATES, ...CENSUS_BEA_RELEASE_DATES, ...G17_RELEASE_DATES };
  for (const [relIdStr, dates] of Object.entries(officialDates)) {
    const relId = Number(relIdStr);
    const releaseMeta = FRED_RELEASES.find(r => r.id === relId);
    if (!releaseMeta) continue;
    const byMonth = new Map();
    for (const date of dates) {
      if (date < start || date > end) continue;
      const monthKey = date.slice(0, 7);
      if (!byMonth.has(monthKey)) byMonth.set(monthKey, []);
      byMonth.get(monthKey).push(date);
    }
    for (const [monthKey, officialMonth] of byMonth) {
      const fredSet = fredMonthDates.get(`${relId}_${monthKey}`);
      if (fredSet) {
        officialChecked += 1;
        const fredOnly = [...fredSet].filter(d => !officialMonth.includes(d));
        if (fredOnly.length > 0) {
          officialMismatches.push({
            releaseId: relId,
            title: releaseMeta.title,
            month: monthKey,
            official: officialMonth,
            fred: [...fredSet].sort(),
          });
          continue; // 불일치 달은 보충하지 않음 (인접일 중복 이벤트 방지)
        }
      }
      const toAdd = fredSet ? officialMonth.filter(d => !fredSet.has(d)) : officialMonth;
      for (const date of toAdd) {
        allRecords.push({ date, release_id: relId, release_name: releaseMeta.name, releaseMeta });
        officialFallbackCount += 1;
      }
    }
  }

  const events = allRecords.map(rd => {
    const release = rd.releaseMeta || {};
    const releaseName = rd.release_name || release.name || '';
    const title = release.title || mapFredReleaseName(releaseName);
    if (!title) return null;
    const etTime = release.timeEt || defaultFredReleaseTimeEt(releaseName);
    const kst = etToKst(rd.date, etTime);
    return {
      id: `fred_${rd.release_id}_${rd.date}`,
      agencyKey: 'fed',
      date: kst.date,
      time: kst.time,
      title,
      note: `${releaseName} · ${etTime} ET`,
    };
  }).filter(Boolean);

  if (fredRecordCount === 0) {
    return {
      success: false,
      partial: false,
      events: [],
      count: 0,
      sourceRecords: 0,
      officialFallbackCount: 0,
      officialChecked: 0,
      officialMismatches: [],
      failures,
      error: failures.length > 0 ? `${failures.length} FRED release(s) failed` : 'No FRED release dates returned',
    };
  }

  return {
    success: failures.length === 0,
    partial: failures.length > 0,
    events,
    count: events.length,
    sourceRecords: fredRecordCount,
    officialFallbackCount,
    officialChecked,
    officialMismatches,
    failures,
    error: failures.length > 0 ? `${failures.length} FRED release(s) failed` : null,
  };
}

function generateFomcEvents() {
  return FOMC_MEETINGS.map(m => {
    const utc = new Date(m.decisionUtc);
    const kst = new Date(utc.getTime() + 9 * 3600 * 1000);
    const dateStr = `${kst.getUTCFullYear()}-${String(kst.getUTCMonth() + 1).padStart(2, '0')}-${String(kst.getUTCDate()).padStart(2, '0')}`;
    const timeStr = `${String(kst.getUTCHours()).padStart(2, '0')}:${String(kst.getUTCMinutes()).padStart(2, '0')}`;
    const titleSuffix = m.pressConf ? ' + 의장 회견' : '';
    return {
      id: `fomc_${m.year}_${m.meeting.replace(/[월\s]/g, '')}`,
      agencyKey: 'fed',
      date: dateStr,
      time: timeStr,
      title: `FOMC ${m.meeting} 금리결정${titleSuffix}`,
      note: `Fed 공식 일정 · 14:00 ET (KST 기준 다음날 ${timeStr})`,
    };
  });
}

function generateBeigeBookEvents() {
  return FOMC_MEETINGS.map(m => {
    const fomcUtc = new Date(m.decisionUtc);
    const bbDate = new Date(fomcUtc.getUTCFullYear(), fomcUtc.getUTCMonth(), fomcUtc.getUTCDate());
    bbDate.setDate(bbDate.getDate() - 14);
    const etDate = fmtKey(bbDate);
    const kst = etToKst(etDate, '14:00');
    return {
      id: `beige_${m.year}_${m.meeting.replace(/[월\s]/g, '')}`,
      agencyKey: 'fed',
      date: kst.date,
      time: kst.time,
      title: `Fed Beige Book (${m.meeting} FOMC 대비)`,
      note: `${m.meeting} FOMC 회의 14일 전 (수요일) · 14:00 ET`,
    };
  });
}

// FOMC 의사록은 금리결정일 3주(21일) 후 14:00 ET에 공개된다는 연준 공식 규칙으로 생성.
// FRED에는 의사록 release가 없어 그동안 fed.ics에 빠져 있었고, 의사록 발표 주마다
// FF 교차검증 mismatch로 발행이 막혔음(2026-10-07·11-18·12-30 모두 결정일+21일과 일치 확인).
function generateFomcMinutesEvents() {
  return FOMC_MEETINGS.map(m => {
    const fomcUtc = new Date(m.decisionUtc);
    const minDate = new Date(fomcUtc.getUTCFullYear(), fomcUtc.getUTCMonth(), fomcUtc.getUTCDate());
    minDate.setDate(minDate.getDate() + 21);
    const etDate = fmtKey(minDate);
    const kst = etToKst(etDate, '14:00');
    return {
      id: `fomc_minutes_${m.year}_${m.meeting.replace(/[월\s]/g, '')}`,
      agencyKey: 'fed',
      date: kst.date,
      time: kst.time,
      title: `FOMC 의사록 (${m.meeting} 회의)`,
      note: `${m.meeting} FOMC 금리결정 3주 후 · 14:00 ET`,
    };
  });
}

// FRED 이벤트 id(`fred_50_YYYY-MM-DD`)에서 NFP의 ET 발표일을 월별로 추출.
// event.date는 KST 변환본이라 ET 기준일과 어긋날 수 있어 id 쪽을 쓴다.
function nfpDatesByMonth(fredEvents) {
  const prefix = 'fred_50_';
  const map = new Map();
  for (const ev of fredEvents) {
    if (!ev.id.startsWith(prefix)) continue;
    const [y, m, d] = ev.id.slice(prefix.length).split('-').map(Number);
    const key = `${y}-${m}`;
    const date = new Date(y, m - 1, d);
    if (!map.has(key) || date < map.get(key)) map.set(key, date);
  }
  return map;
}

function generateUsScheduledIndicators(rangeStart, rangeEnd, nfpByMonth = new Map(), umichDates = UMICH_RELEASE_DATES) {
  const events = [];
  const cur = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1);
  const last = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth() + 1, 0);
  const addEvent = (date, etTime, title, idPrefix, note) => {
    if (!date || date < rangeStart || date > rangeEnd) return;
    const dateStr = fmtKey(date);
    const kst = etToKst(dateStr, etTime);
    events.push({
      id: `${idPrefix}_${dateStr}`,
      agencyKey: 'fed',
      date: kst.date,
      time: kst.time,
      title,
      note,
    });
  };

  while (cur <= last) {
    const yy = cur.getFullYear();
    const mm = cur.getMonth();
    const ismMfg = nthBusinessDayOfMonth(yy, mm, 1);
    const ismSvc = nthBusinessDayOfMonth(yy, mm, 3);
    const adpDate = adpReleaseDate(yy, mm, nfpByMonth.get(`${yy}-${mm + 1}`));
    const challengerDate = nthThursdayOfMonth(yy, mm, 1);
    const qraBE = qraBorrowingEstDate(yy, mm);
    const qraRS = qraRefundingStmtDate(yy, mm);
    const umOfficial = umichDates[`${yy}-${String(mm + 1).padStart(2, '0')}`];
    const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
    const umFinal = umOfficial ? parseKey(umOfficial[1]) : lastFridayOfMonth(yy, mm);
    const umPrelim = umOfficial ? parseKey(umOfficial[0]) : new Date(umFinal.getFullYear(), umFinal.getMonth(), umFinal.getDate() - 14);
    const cbOfficial = CB_CONF_RELEASE_DATES[`${yy}-${String(mm + 1).padStart(2, '0')}`];
    const cbConf = cbOfficial ? parseKey(cbOfficial) : lastTuesdayOfMonth(yy, mm);

    addEvent(ismMfg, '10:00', '미국 ISM 제조업 PMI', 'ism_mfg', 'ISM Manufacturing PMI · 10:00 ET · 매월 1번째 영업일');
    addEvent(ismMfg, '09:45', 'S&P 글로벌 제조업 PMI (확정)', 'spg_mfg_final', 'S&P Global US Manufacturing PMI Final · 9:45 ET');
    addEvent(ismSvc, '10:00', '미국 ISM 서비스업 PMI', 'ism_svc', 'ISM Services PMI · 10:00 ET · 매월 3번째 영업일');
    addEvent(ismSvc, '09:45', 'S&P 글로벌 서비스업·종합 PMI (확정)', 'spg_svc_final', 'S&P Global US Services + Composite PMI Final · 9:45 ET');
    addEvent(adpDate, '08:15', '미국 ADP 민간고용', 'adp_nfp', 'ADP National Employment Report · 8:15 ET · 고용지표(NFP) 직전 수요일');
    addEvent(challengerDate, '07:30', '미국 챌린저 감원계획', 'challenger', 'Challenger Job Cut Report · 7:30 ET');
    addEvent(qraBE, '15:00', 'QRA — 분기 차입 추정치', 'qra_be', 'Treasury Quarterly Borrowing Estimate · 15:00 ET');
    addEvent(qraRS, '08:30', 'QRA — 분기 환매 성명', 'qra_rs', 'Treasury Quarterly Refunding Statement · 8:30 ET');
    if (umPrelim.getMonth() === mm) addEvent(umPrelim, '10:00', '미시간대 소비자심리 (예비)', 'umich_prelim', `University of Michigan Surveys of Consumers (Preliminary) · 10:00 ET${umOfficial ? '' : ' · 추정'}`);
    addEvent(umFinal, '10:00', '미시간대 소비자심리 (확정)', 'umich_final', `University of Michigan Surveys of Consumers (Final) · 10:00 ET${umOfficial ? '' : ' · 추정'}`);
    addEvent(cbConf, '10:00', 'CB 소비자신뢰지수', 'cb_conf', 'Conference Board Consumer Confidence Index · 10:00 ET');
    cur.setMonth(cur.getMonth() + 1);
  }

  return events;
}

function parseFedTime(s) {
  if (!s) return null;
  const m = String(s).match(/(\d{1,2}):(\d{2})\s*([ap])\.?m\.?/i);
  if (!m) return null;
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ampm = m[3].toLowerCase();
  if (ampm === 'p' && hh < 12) hh += 12;
  if (ampm === 'a' && hh === 12) hh = 0;
  return { h: hh, m: mm };
}

function parseFedSpeechTitle(rawTitle, type) {
  const actionMap = {
    'Speech': '연설',
    'Discussion': '토론',
    'Panel Discussion': '패널토론',
    'Testimony': '증언',
    'Event': '행사',
    'Welcoming Remarks': '환영사',
    'Opening Remarks': '개회사',
    'Keynote': '기조연설',
    'Conversation': '대담',
    'Q&A': '질의응답',
    'Fireside Chat': '대담',
  };
  const parts = String(rawTitle || '').split(/\s+-\s+/);
  if (parts.length < 2) {
    const fallback = type === 'Testimony' ? '증언' : '연설';
    return { short: rawTitle || fallback, action: fallback };
  }
  const action = parts[0].trim();
  const personPart = parts.slice(1).join(' - ').trim();
  const lastName = (personPart.split(/\s+/).pop() || '').replace(/[^A-Za-z]/g, '');
  const actionKr = actionMap[action] || (type === 'Testimony' ? '증언' : action);
  return { short: lastName ? `${lastName} ${actionKr}` : actionKr, action: actionKr };
}

async function fetchFedSpeechEvents() {
  const text = await fetchText(FED_CALENDAR_URL);
  const data = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text);
  const events = [];

  for (const item of data.events || []) {
    if (!['Speeches', 'Testimony'].includes(item.type)) continue;
    if (!item.month || !item.days) continue;
    const [yy, mm] = String(item.month).split('-').map(Number);
    const days = String(item.days).split(',').map(d => parseInt(d.trim(), 10)).filter(Number.isFinite);
    const t = parseFedTime(item.time);
    const etH = t ? t.h : 14;
    const etM = t ? t.m : 0;
    const titleInfo = parseFedSpeechTitle(item.title, item.type);

    for (const day of days) {
      const eventDate = new Date(yy, mm - 1, day);
      if (eventDate < startDate || eventDate > endDate) continue;
      const dateStr = `${yy}-${String(mm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const kst = etToKst(dateStr, `${String(etH).padStart(2, '0')}:${String(etM).padStart(2, '0')}`);
      const noteParts = [];
      if (item.location) noteParts.push(item.location);
      noteParts.push(`${item.time || 'TBD'} ET`);
      if (item.title) noteParts.push(item.title);
      events.push({
        id: `fed_speech_${dateStr}_${day}_${(item.title || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`,
        agencyKey: 'fed_speech',
        date: kst.date,
        time: kst.time,
        title: titleInfo.short,
        note: noteParts.join(' · '),
      });
    }
  }

  return events;
}

function dedupeSort(events) {
  const map = new Map();
  for (const event of events) map.set(event.id, event);
  return [...map.values()].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if ((a.time || '') !== (b.time || '')) return (a.time || '').localeCompare(b.time || '');
    return a.title.localeCompare(b.title);
  });
}

function escIcs(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function eventsToIcs(events, calendarName) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Korea Econ Cal Data//Automated US Schedule//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escIcs(calendarName)}`,
    'X-WR-TIMEZONE:Asia/Seoul',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Seoul',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0900',
    'TZOFFSETTO:+0900',
    'TZNAME:KST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  for (const event of events) {
    const start = `${event.date.replace(/-/g, '')}T${(event.time || '09:00').replace(':', '')}00`;
    const end = new Date(`${event.date}T${event.time || '09:00'}:00`);
    end.setHours(end.getHours() + 1);
    const endStr = `${end.getFullYear()}${String(end.getMonth() + 1).padStart(2, '0')}${String(end.getDate()).padStart(2, '0')}T${String(end.getHours()).padStart(2, '0')}${String(end.getMinutes()).padStart(2, '0')}00`;
    const stamp = fmtUtcStamp(new Date(`${event.date}T${event.time || '09:00'}:00+09:00`));
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escIcs(event.id)}@korea-econ-cal-data`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Asia/Seoul:${start}`,
      `DTEND;TZID=Asia/Seoul:${endStr}`,
      `SUMMARY:${escIcs(event.title)}`,
      `DESCRIPTION:${escIcs(event.note || '')}`,
      'LOCATION:United States',
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

function writeIfChanged(filename, content) {
  const filePath = path.join(DATA_DIR, filename);
  const previous = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  if (previous === content) return false;
  if (!DRY_RUN) fs.writeFileSync(filePath, content);
  return true;
}

function updateManifest(changes) {
  const manifestPath = path.join(DATA_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const uploadedAt = now.toISOString();
  let changed = false;

  for (const change of changes) {
    if (!change.changed && manifest.agencies?.[change.agencyKey]?.filename === change.filename) continue;
    manifest.agencies ||= {};
    manifest.agencies[change.agencyKey] = {
      filename: change.filename,
      uploadedAt: change.changed ? uploadedAt : (manifest.agencies[change.agencyKey]?.uploadedAt || uploadedAt),
    };
    changed = true;
  }

  if (changed) {
    manifest.updatedAt = uploadedAt;
    if (!DRY_RUN) fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  return changed;
}

function writeReport(report) {
  if (!fs.existsSync(REPORT_DIR) && !DRY_RUN) fs.mkdirSync(REPORT_DIR, { recursive: true });
  const output = JSON.stringify(report, null, 2) + '\n';
  if (DRY_RUN) {
    process.stdout.write(output);
    return;
  }
  fs.writeFileSync(path.join(REPORT_DIR, 'us-sync-report.json'), output);
}

async function main() {
  const report = {
    generatedAt: now.toISOString(),
    dryRun: DRY_RUN,
    window: { start: fmtKey(startDate), end: fmtKey(endDate) },
    fred: null,
    fed: null,
    fedSpeech: null,
    umich: null,
    manifestChanged: false,
  };

  let fredResult;
  try {
    fredResult = await fetchFredEvents();
  } catch (err) {
    fredResult = { success: false, events: [], error: err.message };
  }
  report.fred = {
    success: fredResult.success,
    skipped: !!fredResult.skipped,
    partial: !!fredResult.partial,
    count: fredResult.count || 0,
    sourceRecords: fredResult.sourceRecords || 0,
    officialFallback: fredResult.officialFallbackCount || 0,
    officialChecked: fredResult.officialChecked || 0,
    officialMismatches: fredResult.officialMismatches || [],
    failures: fredResult.failures || [],
    error: fredResult.error || null,
  };

  let umichDates = UMICH_RELEASE_DATES;
  try {
    const { dates, years } = await fetchUmichReleaseDates();
    umichDates = { ...UMICH_RELEASE_DATES, ...dates };
    const drift = Object.keys(dates).filter(k => UMICH_RELEASE_DATES[k] && UMICH_RELEASE_DATES[k].join() !== dates[k].join());
    report.umich = { source: 'official-pdf', years, changedFromBuiltin: drift, error: null };
  } catch (err) {
    report.umich = { source: 'builtin', years: [], changedFromBuiltin: [], error: err.message };
  }

  const generatedFedEvents = dedupeSort([
    ...(fredResult.events || []),
    ...generateFomcEvents(),
    ...generateFomcMinutesEvents(),
    ...generateBeigeBookEvents(),
    ...generateUsScheduledIndicators(startDate, endDate, nfpDatesByMonth(fredResult.events || []), umichDates),
  ]);
  const fedIcs = eventsToIcs(generatedFedEvents, 'US Economic Data Releases');
  const shouldWriteFed = !!fredResult.success || !!fredResult.partial;
  const fedChanged = shouldWriteFed ? writeIfChanged('fed.ics', fedIcs) : false;
  report.fed = {
    count: generatedFedEvents.length,
    changed: fedChanged,
    skippedWrite: !shouldWriteFed,
    filename: 'fed.ics',
  };

  let speechEvents = [];
  let speechError = null;
  try {
    speechEvents = dedupeSort(await fetchFedSpeechEvents());
  } catch (err) {
    speechError = err.message;
  }
  const speechChanged = speechEvents.length > 0
    ? writeIfChanged('fed_speech.ics', eventsToIcs(speechEvents, 'Federal Reserve Speeches and Testimony'))
    : false;
  report.fedSpeech = {
    count: speechEvents.length,
    changed: speechChanged,
    error: speechError,
    filename: 'fed_speech.ics',
  };

  const manifestInputs = [];
  if (shouldWriteFed || fs.existsSync(path.join(DATA_DIR, 'fed.ics'))) {
    manifestInputs.push({ agencyKey: 'fed', filename: 'fed.ics', changed: fedChanged });
  }
  if (speechEvents.length > 0 || fs.existsSync(path.join(DATA_DIR, 'fed_speech.ics'))) {
    manifestInputs.push({ agencyKey: 'fed_speech', filename: 'fed_speech.ics', changed: speechChanged });
  }
  report.manifestChanged = updateManifest(manifestInputs);

  writeReport(report);
  console.error(`US sync complete: fed=${report.fed.count} speech=${report.fedSpeech.count} dryRun=${DRY_RUN}`);
}

await main();
