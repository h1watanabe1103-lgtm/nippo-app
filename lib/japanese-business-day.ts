const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(dateText: string): Date {
  if (!DATE_PATTERN.test(dateText)) {
    throw new Error("日付はYYYY-MM-DD形式で指定してください。");
  }
  const date = new Date(dateText + "T00:00:00.000Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateText) {
    throw new Error("正しい日付を指定してください。");
  }
  return date;
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function nthWeekday(year: number, month: number, weekday: number, occurrence: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  const day = 1 + offset + (occurrence - 1) * 7;
  return formatDate(new Date(Date.UTC(year, month - 1, day)));
}

function equinoxDay(year: number, spring: boolean): number {
  // 1980～2099年に用いる近似式。官報公表前の将来年は確定値ではありません。
  const base = spring ? 20.8431 : 23.2488;
  return Math.floor(base + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
}

function holidaysForYear(year: number): Set<string> {
  const fixedAndCalendarHolidays = new Set<string>([
    year + "-01-01",
    nthWeekday(year, 1, 1, 2),
    year + "-02-11",
    year + "-02-23",
    year + "-03-" + String(equinoxDay(year, true)).padStart(2, "0"),
    year + "-04-29",
    year + "-05-03",
    year + "-05-04",
    year + "-05-05",
    nthWeekday(year, 7, 1, 3),
    year + "-08-11",
    nthWeekday(year, 9, 1, 3),
    year + "-09-" + String(equinoxDay(year, false)).padStart(2, "0"),
    nthWeekday(year, 10, 1, 2),
    year + "-11-03",
    year + "-11-23",
  ]);

  // 祝日に挟まれた平日（国民の休日）を追加します。
  const citizenHolidays = new Set<string>();
  const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
  for (let index = 1; index < daysInYear - 1; index += 1) {
    const date = new Date(Date.UTC(year, 0, index + 1));
    const current = formatDate(date);
    const previous = formatDate(addDays(date, -1));
    const next = formatDate(addDays(date, 1));
    if (!fixedAndCalendarHolidays.has(current) &&
        fixedAndCalendarHolidays.has(previous) &&
        fixedAndCalendarHolidays.has(next)) {
      citizenHolidays.add(current);
    }
  }

  // 日曜日に当たる祝日の振替休日を、直後の休日でない日に設定します。
  const substituteHolidays = new Set<string>();
  for (const holiday of fixedAndCalendarHolidays) {
    const date = parseDate(holiday);
    if (date.getUTCDay() !== 0) continue;
    let candidate = addDays(date, 1);
    let candidateText = formatDate(candidate);
    while (fixedAndCalendarHolidays.has(candidateText) ||
           citizenHolidays.has(candidateText) ||
           substituteHolidays.has(candidateText)) {
      candidate = addDays(candidate, 1);
      candidateText = formatDate(candidate);
    }
    if (candidate.getUTCFullYear() === year) substituteHolidays.add(candidateText);
  }

  return new Set([...fixedAndCalendarHolidays, ...citizenHolidays, ...substituteHolidays]);
}

export function isJapanesePublicHoliday(dateText: string): boolean {
  const date = parseDate(dateText);
  return holidaysForYear(date.getUTCFullYear()).has(dateText);
}

function isBusinessDay(date: Date): boolean {
  const dateText = formatDate(date);
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !isJapanesePublicHoliday(dateText);
}

/** 指定日の翌日以降で、土日・日本の祝日を避けた最初の営業日を返します。 */
export function getNextJapaneseBusinessDay(dateText: string): string {
  let candidate = addDays(parseDate(dateText), 1);
  while (!isBusinessDay(candidate)) candidate = addDays(candidate, 1);
  return formatDate(candidate);
}

/** 指定日の前日（暦日）を返します。 */
export function getPreviousCalendarDay(dateText: string): string {
  return formatDate(addDays(parseDate(dateText), -1));
}

/** 指定日の前日以前で、土日・日本の祝日を避けた直近の営業日を返します。 */
export function getPreviousJapaneseBusinessDay(dateText: string): string {
  let candidate = addDays(parseDate(dateText), -1);
  while (!isBusinessDay(candidate)) candidate = addDays(candidate, -1);
  return formatDate(candidate);
}
