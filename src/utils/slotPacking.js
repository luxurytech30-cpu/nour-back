const MAIN_SERVICE_ID = "69cfd289552958c7c5878a5f";
function mainServiceDuration(barber, fallback = 30) {
  const assignment = barber?.barberServices?.find(item => String(item.serviceId?._id || item.serviceId) === MAIN_SERVICE_ID && item.isActive !== false);
  const duration = Number(assignment?.durationMin);
  return Number.isInteger(duration) && duration > 0 ? duration : Number(barber?.slotMinutes || fallback);
}
function subtractRanges(base, blocks) {
  return blocks.reduce((ranges, [start, end]) => ranges.flatMap(([s, e]) =>
    end <= s || start >= e ? [[s, e]] : [...(start > s ? [[s, start]] : []), ...(end < e ? [[end, e]] : [])]), base);
}
function dynamicSlots(freeRanges, duration, { appointmentStarts, shortestServiceMinutes } = {}) {
  if (!Number.isInteger(duration) || duration <= 0) return [];
  const slots = [];
  for (const [start, end] of freeRanges) {
    const endAlignedStart = end - duration;
    const canAlignWithNextAppointment =
      appointmentStarts?.has(end) && endAlignedStart - start >= shortestServiceMinutes;
    for (let time = start; time + duration <= end; time += duration) {
      const remainingAfter = endAlignedStart - time;
      // Replace the last option only if its small gap can be absorbed by
      // a bookable interval on the left.
      const slotStart = canAlignWithNextAppointment && remainingAfter > 0 && remainingAfter < shortestServiceMinutes
        ? endAlignedStart
        : time;
      slots.push({ start: slotStart, end: slotStart + duration });
    }
  }
  return slots;
}
module.exports = { MAIN_SERVICE_ID, mainServiceDuration, subtractRanges, dynamicSlots };
