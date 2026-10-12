const DEFAULT_TIME_ZONE = "Asia/Jerusalem";

function getSafeTimeZone(timeZone) {
  return typeof timeZone === "string" && timeZone.trim()
    ? timeZone.trim()
    : DEFAULT_TIME_ZONE;
}

const zonedFormatters = new Map();

function getZonedParts(dateInput, timeZone = DEFAULT_TIME_ZONE) {
  const date = new Date(dateInput);
  const zone = getSafeTimeZone(timeZone);
  let formatter = zonedFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: getSafeTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    });
    if (zonedFormatters.size >= 50) zonedFormatters.clear();
    zonedFormatters.set(zone, formatter);
  }

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function dateToZonedDateString(dateInput, timeZone = DEFAULT_TIME_ZONE) {
  const parts = getZonedParts(dateInput, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0",
  )}-${String(parts.day).padStart(2, "0")}`;
}

function dateToZonedMinutes(dateInput, timeZone = DEFAULT_TIME_ZONE) {
  const parts = getZonedParts(dateInput, timeZone);
  return parts.hour * 60 + parts.minute;
}

function getTimeZoneOffsetMs(utcDate, timeZone = DEFAULT_TIME_ZONE) {
  const parts = getZonedParts(utcDate, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );

  return asUtc - new Date(utcDate).getTime();
}

function zonedDateTimeToUtc(dateStr, timeStr, timeZone = DEFAULT_TIME_ZONE) {
  const [year, month, day] = String(dateStr).split("-").map(Number);
  const [hour, minute = 0, second = 0] = String(timeStr).split(":").map(Number);
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);

  let utcTime =
    localAsUtc - getTimeZoneOffsetMs(new Date(localAsUtc), timeZone);

  const correctedOffset = getTimeZoneOffsetMs(new Date(utcTime), timeZone);
  utcTime = localAsUtc - correctedOffset;

  return new Date(utcTime);
}

function buildZonedDayRange(dateStr, timeZone = DEFAULT_TIME_ZONE) {
  const [year, month, day] = String(dateStr).split("-").map(Number);
  const nextDayUtc = new Date(Date.UTC(year, month - 1, day + 1));
  const nextDateStr = `${nextDayUtc.getUTCFullYear()}-${String(
    nextDayUtc.getUTCMonth() + 1,
  ).padStart(2, "0")}-${String(nextDayUtc.getUTCDate()).padStart(2, "0")}`;

  return {
    dayStart: zonedDateTimeToUtc(dateStr, "00:00:00", timeZone),
    dayEnd: new Date(
      zonedDateTimeToUtc(nextDateStr, "00:00:00", timeZone).getTime() - 1,
    ),
  };
}

module.exports = {
  DEFAULT_TIME_ZONE,
  buildZonedDayRange,
  dateToZonedDateString,
  dateToZonedMinutes,
  getSafeTimeZone,
  zonedDateTimeToUtc,
};
