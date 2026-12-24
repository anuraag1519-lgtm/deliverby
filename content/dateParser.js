(function (global) {
  'use strict';

  const MONTHS = {
    jan: 0, january: 0,
    feb: 1, february: 1,
    mar: 2, march: 2,
    apr: 3, april: 3,
    may: 4,
    jun: 5, june: 5,
    jul: 6, july: 6,
    aug: 7, august: 7,
    sep: 8, sept: 8, september: 8,
    oct: 9, october: 9,
    nov: 10, november: 10,
    dec: 11, december: 11,
  };

  const WEEKDAYS = {
    sun: 0, sunday: 0,
    mon: 1, monday: 1,
    tue: 2, tues: 2, tuesday: 2,
    wed: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4,
    fri: 5, friday: 5,
    sat: 6, saturday: 6,
  };

  const MONTH_NAMES_SHORT = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];

  const MONTH_PATTERN =
    '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const WEEKDAY_PATTERN =
    '(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
  const DAY_PATTERN = '(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?';
  const YEAR_PATTERN = '(20\\d{2})';
  const RANGE_SEP = '\\s*(?:[-–—]|to)\\s*';

  // Single absolute date token (optional leading weekday, optional year):
  //   - Day-first:   "Thu, 24 Dec", "24th December 2026", "24 Dec"
  //   - Month-first: "Dec 24", "Thursday, December 24, 2026", "Dec 24th"
  const RE_DAY_MONTH = new RegExp(
    `\\b(?:${WEEKDAY_PATTERN},?\\s+)?(${DAY_PATTERN})\\s+(${MONTH_PATTERN})\\b(?:[,.]?\\s+${YEAR_PATTERN})?`,
    'i'
  );
  const RE_MONTH_DAY = new RegExp(
    `\\b(?:${WEEKDAY_PATTERN},?\\s+)?(${MONTH_PATTERN})\\s+(${DAY_PATTERN})\\b(?:[,.]?\\s+${YEAR_PATTERN})?`,
    'i'
  );

  // Date ranges — checked before single dates so we always keep the LATEST date
  // in the range (conservative choice for hard deadlines: if a package may arrive
  // between 24 and 26 Dec, we must treat Dec 26 as the guaranteed deadline date).
  const RE_RANGE_DM_TO_DM = new RegExp(
    `\\b(?:${WEEKDAY_PATTERN},?\\s+)?(${DAY_PATTERN})\\s+(${MONTH_PATTERN})(?:[,.]?\\s+${YEAR_PATTERN})?${RANGE_SEP}(?:${WEEKDAY_PATTERN},?\\s+)?(${DAY_PATTERN})\\s+(${MONTH_PATTERN})(?:[,.]?\\s+${YEAR_PATTERN})?\\b`,
    'i'
  );
  const RE_RANGE_MD_TO_MD = new RegExp(
    `\\b(?:${WEEKDAY_PATTERN},?\\s+)?(${MONTH_PATTERN})\\s+(${DAY_PATTERN})(?:[,.]?\\s+${YEAR_PATTERN})?${RANGE_SEP}(?:${WEEKDAY_PATTERN},?\\s+)?(${MONTH_PATTERN})\\s+(${DAY_PATTERN})(?:[,.]?\\s+${YEAR_PATTERN})?\\b`,
    'i'
  );
  const RE_RANGE_DD_MONTH = new RegExp(
    `\\b(?:${WEEKDAY_PATTERN},?\\s+)?(${DAY_PATTERN})${RANGE_SEP}(?:${WEEKDAY_PATTERN},?\\s+)?(${DAY_PATTERN})\\s+(${MONTH_PATTERN})(?:[,.]?\\s+${YEAR_PATTERN})?\\b`,
    'i'
  );
  const RE_RANGE_MONTH_DD = new RegExp(
    `\\b(?:${WEEKDAY_PATTERN},?\\s+)?(${MONTH_PATTERN})\\s+(${DAY_PATTERN})${RANGE_SEP}(?:${WEEKDAY_PATTERN},?\\s+)?(${DAY_PATTERN})(?:[,.]?\\s+${YEAR_PATTERN})?\\b`,
    'i'
  );
  const RE_RANGE_REL_TO_ABS = new RegExp(
    `\\b(day\\s+after\\s+tomorrow|tomorrow|overnight|today|same[-\\s]?day)${RANGE_SEP}(.+)$`,
    'i'
  );

  // Explicit "unavailable / out of stock" phrases
  const UNAVAILABLE_PATTERNS = [
    /currently\s+unavailable/i,
    /currently\s+not\s+available/i,
    /temporarily\s+out\s+of\s+stock/i,
    /currently\s+out\s+of\s+stock/i,
    /\bout\s+of\s+stock\b/i,
    /\bsold\s+out\b/i,
    /\bcoming\s+soon\b/i,
    /no\s+featured\s+offers\s+available/i,
    /cannot\s+be\s+shipped\s+to/i,
    /not\s+deliverable/i,
    /discontinued\s+by\s+manufacturer/i,
  ];

  // Explicit "Delivery in N days" / "Usually delivered in N days" phrasing (common on Flipkart)
  const RE_IN_DAYS =
    /\b(?:usually\s+)?(?:deliver(?:y|s|ed)?|arrives?|get\s+it)\s+(?:in|within)\s+(\d{1,2})(?:\s*(?:[-–—]|to)\s*(\d{1,2}))?\s+days?\b/i;

  const MS_PER_DAY = 24 * 60 * 60 * 1000;

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  }

  function buildValidDate(year, monthIndex, day) {
    const d = new Date(year, monthIndex, day);
    if (
      d.getFullYear() !== year ||
      d.getMonth() !== monthIndex ||
      d.getDate() !== day
    ) {
      return null;
    }
    return d;
  }

  function parseDayNumber(str) {
    return parseInt(String(str).replace(/(st|nd|rd|th)$/i, ''), 10);
  }

  function parseMonthIndex(str) {
    return MONTHS[String(str).toLowerCase()];
  }

  /**
   * Resolves the calendar year for a month/day pair that omits an explicit year.
   * Handles Dec -> Jan rollover (and late-year listings referencing early next year).
   */
  function resolveYear(monthIndex, day, refDate, explicitYear) {
    if (explicitYear) {
      return parseInt(explicitYear, 10);
    }

    const refYear = refDate.getFullYear();
    const refMonth = refDate.getMonth();

    // Explicit rollover: e.g. in December (11) or November (10), a Jan/Feb/Mar
    // delivery date always belongs to the following year.
    if (refMonth >= 10 && monthIndex <= 2) {
      return refYear + 1;
    }

    const candidate = buildValidDate(refYear, monthIndex, day);
    if (!candidate) {
      return refYear;
    }

    // If the candidate date is more than 7 days in the past, assume next year.
    // (Using a small 7-day grace window prevents a slightly stale date from
    // jumping a full year forward.)
    const diffDays = (candidate.getTime() - refDate.getTime()) / MS_PER_DAY;
    if (diffDays < -7) {
      return refYear + 1;
    }

    return refYear;
  }

  function makeDate(dayStr, monthStr, yearStr, refDate) {
    const day = parseDayNumber(dayStr);
    const monthIndex = parseMonthIndex(monthStr);
    if (Number.isNaN(day) || monthIndex === undefined) {
      return null;
    }
    const year = resolveYear(monthIndex, day, refDate, yearStr);
    return buildValidDate(year, monthIndex, day);
  }

  /**
   * Parses a relative keyword ("today", "tomorrow", "overnight", "day after tomorrow").
   * Note: "Overnight" is mapped to tomorrow (+1 day) as the conservative calendar-day ETA.
   */
  function matchRelativeKeyword(text, refDate) {
    if (/\bday\s+after\s+tomorrow\b/i.test(text)) {
      return { date: addDays(refDate, 2), key: 'day-after-tomorrow' };
    }
    if (/\btomorrow\b/i.test(text)) {
      return { date: addDays(refDate, 1), key: 'tomorrow' };
    }
    if (/\bovernight\b/i.test(text)) {
      return { date: addDays(refDate, 1), key: 'overnight' };
    }
    if (/\b(today|same[-\s]?day)\b/i.test(text)) {
      return { date: startOfDay(refDate), key: 'today' };
    }
    return null;
  }

  function parseSingleAbsolute(text, refDate) {
    let m = text.match(RE_DAY_MONTH);
    if (m) {
      const date = makeDate(m[1], m[2], m[3], refDate);
      if (date) {
        return { date, matchedBy: 'date:day-month' };
      }
    }

    m = text.match(RE_MONTH_DAY);
    if (m) {
      const date = makeDate(m[2], m[1], m[3], refDate);
      if (date) {
        return { date, matchedBy: 'date:month-day' };
      }
    }

    return null;
  }

  function matchWeekdayOnly(text, refDate) {
    const re = new RegExp(`\\b(${WEEKDAY_PATTERN})\\b`, 'i');
    const m = text.match(re);
    if (!m) {
      return null;
    }
    const targetDay = WEEKDAYS[m[1].toLowerCase()];
    if (targetDay === undefined) {
      return null;
    }
    const currentDay = refDate.getDay();
    let delta = (targetDay - currentDay + 7) % 7;
    if (delta === 0) {
      delta = 7; // "Get it by Friday" stated on a Friday typically means next Friday.
    }
    return { date: addDays(refDate, delta), matchedBy: 'weekday-only' };
  }

  function normalizeText(rawText) {
    return String(rawText || '')
      .replace(/[\u00A0\s]+/g, ' ')
      .trim();
  }

  function formatShortDate(date, referenceDate) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      return null;
    }
    const ref = referenceDate ? startOfDay(referenceDate) : startOfDay(new Date());
    const base = `${MONTH_NAMES_SHORT[date.getMonth()]} ${date.getDate()}`;
    if (date.getFullYear() !== ref.getFullYear()) {
      return `${base}, ${date.getFullYear()}`;
    }
    return base;
  }

  function makeResult(fields, raw, refDate) {
    const date = fields.date || null;
    return {
      status: fields.status,
      date,
      startDate: fields.startDate || date,
      isRange: Boolean(fields.isRange),
      label: date ? formatShortDate(date, refDate) : null,
      raw,
      matchedBy: fields.matchedBy || null,
    };
  }

  /**
   * Ensures endDate is never before startDate when a range wraps across Dec -> Jan
   * without explicit years.
   */
  function ensureRangeOrder(startDate, endDate, endHadExplicitYear) {
    if (startDate && endDate && endDate < startDate && !endHadExplicitYear) {
      return buildValidDate(
        endDate.getFullYear() + 1,
        endDate.getMonth(),
        endDate.getDate()
      );
    }
    return endDate;
  }

  /**
   * Parses an e-commerce delivery promise string into a normalized result object.
   *
   * For date ranges (e.g. "24 - 26 Dec"), the LATEST date is used as `date`
   * so hard-deadline filtering stays conservative and never marks a risky item
   * as guaranteed on time.
   */
  function parseDeliveryDate(rawText, referenceDate) {
    const refDate = referenceDate ? startOfDay(referenceDate) : startOfDay(new Date());
    const raw = normalizeText(rawText);

    if (!raw) {
      return makeResult({ status: 'unknown', matchedBy: 'empty' }, raw, refDate);
    }

    // 1. Check unavailable / out-of-stock states first
    for (const pattern of UNAVAILABLE_PATTERNS) {
      if (pattern.test(raw)) {
        return makeResult(
          { status: 'unavailable', matchedBy: 'unavailable' },
          raw,
          refDate
        );
      }
    }

    // Ignore secondary paid/Prime upsell clauses like "Or fastest delivery Tomorrow"
    // so we evaluate the primary delivery promise on the line.
    const primary = raw.split(/\bor\s+(?:fastest|get\s+it)\b/i)[0].trim();

    // 2. Date ranges (checked before single dates; ALWAYS use the latest date)
    let m = primary.match(RE_RANGE_DM_TO_DM);
    if (m) {
      const startDate = makeDate(m[1], m[2], m[3], refDate);
      let endDate = makeDate(m[4], m[5], m[6], refDate);
      endDate = ensureRangeOrder(startDate, endDate, Boolean(m[6]));
      if (startDate && endDate) {
        return makeResult(
          { status: 'parsed', date: endDate, startDate, isRange: true, matchedBy: 'range:dm-dm' },
          raw,
          refDate
        );
      }
    }

    m = primary.match(RE_RANGE_MD_TO_MD);
    if (m) {
      const startDate = makeDate(m[2], m[1], m[3], refDate);
      let endDate = makeDate(m[5], m[4], m[6], refDate);
      endDate = ensureRangeOrder(startDate, endDate, Boolean(m[6]));
      if (startDate && endDate) {
        return makeResult(
          { status: 'parsed', date: endDate, startDate, isRange: true, matchedBy: 'range:md-md' },
          raw,
          refDate
        );
      }
    }

    m = primary.match(RE_RANGE_DD_MONTH);
    if (m) {
      const startDate = makeDate(m[1], m[3], m[4], refDate);
      let endDate = makeDate(m[2], m[3], m[4], refDate);
      endDate = ensureRangeOrder(startDate, endDate, Boolean(m[4]));
      if (startDate && endDate) {
        return makeResult(
          { status: 'parsed', date: endDate, startDate, isRange: true, matchedBy: 'range:dd-month' },
          raw,
          refDate
        );
      }
    }

    m = primary.match(RE_RANGE_MONTH_DD);
    if (m) {
      const startDate = makeDate(m[2], m[1], m[4], refDate);
      let endDate = makeDate(m[3], m[1], m[4], refDate);
      endDate = ensureRangeOrder(startDate, endDate, Boolean(m[4]));
      if (startDate && endDate) {
        return makeResult(
          { status: 'parsed', date: endDate, startDate, isRange: true, matchedBy: 'range:month-dd' },
          raw,
          refDate
        );
      }
    }

    m = primary.match(RE_RANGE_REL_TO_ABS);
    if (m) {
      const rel = matchRelativeKeyword(m[1], refDate);
      const endAbs = parseSingleAbsolute(m[2], refDate);
      if (rel && endAbs) {
        const endDate = ensureRangeOrder(rel.date, endAbs.date, false);
        return makeResult(
          {
            status: 'parsed',
            date: endDate,
            startDate: rel.date,
            isRange: true,
            matchedBy: `range:${rel.key}-to-abs`,
          },
          raw,
          refDate
        );
      }
    }

    // 3. Relative keywords ("Today", "Tomorrow", "Overnight", "Day after tomorrow")
    const relative = matchRelativeKeyword(primary, refDate);
    if (relative) {
      return makeResult(
        { status: 'parsed', date: relative.date, matchedBy: `relative:${relative.key}` },
        raw,
        refDate
      );
    }

    // 3b. Relative day offsets ("Usually delivered in 3 days", "Delivery in 2-4 days")
    //     For ranges like "2-4 days", take the latest offset conservatively.
    const inDaysMatch = primary.match(RE_IN_DAYS);
    if (inDaysMatch) {
      const startOffset = parseInt(inDaysMatch[1], 10);
      const endOffset = inDaysMatch[2] ? parseInt(inDaysMatch[2], 10) : startOffset;
      if (startOffset >= 0 && endOffset >= startOffset && endOffset <= 60) {
        return makeResult(
          {
            status: 'parsed',
            date: addDays(refDate, endOffset),
            startDate: addDays(refDate, startOffset),
            isRange: Boolean(inDaysMatch[2]),
            matchedBy: inDaysMatch[2] ? 'relative:in-days-range' : 'relative:in-days',
          },
          raw,
          refDate
        );
      }
    }

    // 4. Single absolute dates ("Thu, 24 Dec", "Thursday, 24 December", "24 Dec", "Dec 24")
    const single = parseSingleAbsolute(primary, refDate);
    if (single) {
      return makeResult(
        { status: 'parsed', date: single.date, matchedBy: single.matchedBy },
        raw,
        refDate
      );
    }

    // 5. Bare weekday fallback ("Get it by Friday")
    const weekday = matchWeekdayOnly(primary, refDate);
    if (weekday) {
      return makeResult(
        { status: 'parsed', date: weekday.date, matchedBy: weekday.matchedBy },
        raw,
        refDate
      );
    }

    return makeResult({ status: 'unknown', matchedBy: 'unmatched' }, raw, refDate);
  }

  /**
   * Parses an HTML <input type="date"> string ("YYYY-MM-DD") into a local start-of-day Date.
   */
  function parseInputDate(isoDateString) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDateString || '').trim());
    if (!m) {
      return null;
    }
    return buildValidDate(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10)
    );
  }

  /**
   * Formats a Date as "YYYY-MM-DD" in local time for <input type="date">.
   */
  function toInputDateString(date) {
    const d = startOfDay(date);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  /**
   * Returns true if etaDate falls on or before deadlineDate (calendar-day comparison).
   */
  function isOnOrBefore(etaDate, deadlineDate) {
    if (!(etaDate instanceof Date) || !(deadlineDate instanceof Date)) {
      return false;
    }
    return startOfDay(etaDate).getTime() <= startOfDay(deadlineDate).getTime();
  }

  const api = {
    parseDeliveryDate,
    parseInputDate,
    toInputDateString,
    formatShortDate,
    isOnOrBefore,
  };

  if (global) {
    global.DeliverByDateParser = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
