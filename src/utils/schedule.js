const {
  DEFAULT_TIME_ZONE,
  dateToZonedDateString,
  dateToZonedMinutes,
  getSafeTimeZone,
} = require("./timeZone");

function timeToMin(t) {
  const [hh, mm] = t.split(":").map(Number);
  return hh * 60 + mm;
}

function rangesToMinutes(ranges) {
  const out = [];
  for (const r of ranges || []) {
    const start = r?.start || r?.startTime;
    const end = r?.end || r?.endTime;
    if (!start || !end) continue;
    const s = timeToMin(start);
    const e = timeToMin(end);
    if (s < e) out.push([s, e]);
  }
  return out;
}

function getDaySchedule(barber, dateStr) {
  const dow = new Date(`${dateStr}T00:00:00`).getDay();
  const dayKey = String(dow);

  const override = (barber.overrides || []).find((o) => o.date === dateStr);

  if (override?.isClosed) {
    return { isClosed: true, hours: [], breaks: [] };
  }

  const hours = override?.hours?.length
    ? override.hours
    : (barber.weeklyHours?.get
        ? barber.weeklyHours.get(dayKey)
        : barber.weeklyHours?.[dayKey]) || [];

  const breaks = override?.breaks?.length
    ? override.breaks
    : (barber.weeklyBreaks?.get
        ? barber.weeklyBreaks.get(dayKey)
        : barber.weeklyBreaks?.[dayKey]) || [];

  return { isClosed: false, hours, breaks };
}

function insideAnyRange(startMin, endMin, ranges) {
  return ranges.some(([s, e]) => startMin >= s && endMin <= e);
}

function overlapsAnyRange(startMin, endMin, ranges) {
  return ranges.some(([s, e]) => startMin < e && endMin > s);
}

function validateAppointmentAgainstSchedule(barber, startAt, endAt) {
  const start = new Date(startAt);
  const end = new Date(endAt);
  const timeZone = getSafeTimeZone(barber?.timezone || DEFAULT_TIME_ZONE);
  const dateStr = dateToZonedDateString(start, timeZone);
  const schedule = getDaySchedule(barber, dateStr);

  if (schedule.isClosed) {
    return { ok: false, message: "This day is closed" };
  }

  if (dateToZonedDateString(end, timeZone) !== dateStr) {
    return { ok: false, message: "Appointment must start and end on the same day" };
  }

  const startMin = dateToZonedMinutes(start, timeZone);
  const endMin = dateToZonedMinutes(end, timeZone);

  if (!(startMin < endMin)) {
    return { ok: false, message: "Invalid time range" };
  }

  const hourRanges = rangesToMinutes(schedule.hours);
  const breakRanges = rangesToMinutes(schedule.breaks);

  if (!insideAnyRange(startMin, endMin, hourRanges)) {
    return { ok: false, message: "Appointment is outside working hours" };
  }

  if (overlapsAnyRange(startMin, endMin, breakRanges)) {
    return { ok: false, message: "Appointment overlaps a break" };
  }

  return { ok: true };
}

module.exports = {
  getDaySchedule,
  rangesToMinutes,
  validateAppointmentAgainstSchedule,
};
