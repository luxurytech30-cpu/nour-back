// Verified against approved Meta template 26898708099800479 (month_report/en).
// BODY: date, name/count/revenue, name/count/revenue. Never drop extra barbers.
function buildDailyReportPages({ date, barbers }) {
  if (!date || !Array.isArray(barbers)) throw new Error("Invalid daily report data");
  const count = Math.max(1, Math.ceil(barbers.length / 2));
  return Array.from({ length: count }, (_, index) => {
    const pair = barbers.slice(index * 2, index * 2 + 2);
    while (pair.length < 2) pair.push({ name: "-", count: 0, revenue: 0 });
    const values = [count > 1 ? `${date} (${index + 1}/${count})` : date];
    for (const barber of pair) {
      if (!barber.name || !Number.isFinite(Number(barber.count)) ||
          !Number.isFinite(Number(barber.revenue))) throw new Error("Invalid barber report values");
      values.push(barber.name, barber.count, barber.revenue);
    }
    return values.map(value => ({ type: "text", text: String(value) }));
  });
}

function buildMonthlyReportParameters({ month, totalRevenue, norRevenue, tarakRevenue }) {
  return [month, String(totalRevenue), String(norRevenue), String(tarakRevenue)];
}

module.exports = { buildDailyReportPages, buildMonthlyReportParameters };
