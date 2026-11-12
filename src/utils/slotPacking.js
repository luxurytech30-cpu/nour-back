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
// Each actual free interval starts a new grid. The selected service only
// determines its end and spacing; unused remainder never invalidates a fit.
function dynamicSlots(freeRanges, duration) {
  if (!Number.isInteger(duration) || duration <= 0) return [];
  const slots = [];
  for (const [start, end] of freeRanges) {
    for (let time = start; time + duration <= end; time += duration) {
      slots.push({ start: time, end: time + duration });
    }
  }
  return slots;
}
module.exports = { MAIN_SERVICE_ID, mainServiceDuration, subtractRanges, dynamicSlots };
