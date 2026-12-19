const { buildDailyReportPages } = require("./reportTemplate");
const { backgroundJobsEnabled, jobsDisabledResult } = require("../config/backgroundJobs");
// const cron = require("node-cron");
// const Appointment = require("../models/Appointment");
// const ReportDispatchLog = require("../models/ReportDispatchLog");
// const { sendWhatsAppToPhone } = require("./sendMessageWa");
// const Service = require("../models/Service");
// const ADMIN_WHATSAPP_PHONE = process.env.ADMIN_WHATSAPP_PHONE || "0543596761";

// function startOfDay(date = new Date()) {
//   const d = new Date(date);
//   d.setHours(0, 0, 0, 0);
//   return d;
// }

// function endOfDay(date = new Date()) {
//   const d = new Date(date);
//   d.setHours(23, 59, 59, 999);
//   return d;
// }
// async function getServicePriceMap() {
//   const services = await Service.find({}).lean();

//   const map = new Map();

//   for (const service of services) {
//     const name = String(service?.name || "").trim();
//     const nameHe = String(service?.nameHe || "").trim();
//     const price = Number(service?.price || 0);

//     if (name) map.set(name.toLowerCase(), price);
//     if (nameHe) map.set(nameHe.toLowerCase(), price);
//   }

//   return map;
// }

// function getAppointmentServicePrice(appointment, servicePriceMap) {
//   const serviceName = String(appointment?.service || "")
//     .trim()
//     .toLowerCase();

//   if (!serviceName) return 0;

//   return Number(servicePriceMap.get(serviceName) || 0);
// }
// function startOfMonth(year, monthIndex) {
//   return new Date(year, monthIndex, 1, 0, 0, 0, 0);
// }

// function endOfMonth(year, monthIndex) {
//   return new Date(year, monthIndex + 1, 0, 23, 59, 59, 999);
// }

// function formatDateIL(date) {
//   return new Date(date).toLocaleDateString("he-IL");
// }

// function formatTimeIL(date) {
//   return new Date(date).toLocaleTimeString("he-IL", {
//     hour: "2-digit",
//     minute: "2-digit",
//   });
// }

// function getStatusLabel(status) {
//   switch (status) {
//     case "booked":
//       return "פעיל";
//     case "done":
//       return "הושלם";
//     case "cancelled":
//       return "בוטל";
//     case "no_show":
//       return "לא הגיע";
//     default:
//       return status || "-";
//   }
// }

// async function alreadySent(type, key) {
//   const existing = await ReportDispatchLog.findOne({ type, key }).lean();
//   return !!existing;
// }

// async function markSent(type, key, meta = {}) {
//   await ReportDispatchLog.create({
//     type,
//     key,
//     meta,
//   });
// }

// async function buildDailyReport(targetDate = new Date()) {
//   const from = startOfDay(targetDate);
//   const to = endOfDay(targetDate);

//   const [appointments, servicePriceMap] = await Promise.all([
//     Appointment.find({
//       startAt: { $gte: from, $lte: to },
//     })
//       .sort({ startAt: 1 })
//       .populate("barberId", "name")
//       .lean(),
//     getServicePriceMap(),
//   ]);

//   const total = appointments.length;
//   const booked = appointments.filter((a) => a.status === "booked").length;
//   const done = appointments.filter((a) => a.status === "done").length;
//   const cancelled = appointments.filter((a) => a.status === "cancelled").length;
//   const noShow = appointments.filter((a) => a.status === "no_show").length;

//   const bookedRevenue = appointments
//     .filter((a) => a.status === "booked")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const doneRevenue = appointments
//     .filter((a) => a.status === "done")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const expectedRevenue = appointments
//     .filter((a) => a.status === "booked" || a.status === "done")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const cancelledRevenue = appointments
//     .filter((a) => a.status === "cancelled")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const noShowRevenue = appointments
//     .filter((a) => a.status === "no_show")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const barberMap = new Map();
//   const barberRevenueMap = new Map();

//   for (const appt of appointments) {
//     const barberName =
//       appt?.barberId && typeof appt.barberId === "object"
//         ? appt.barberId.name || "ללא ספר"
//         : "ללא ספר";

//     const price = getAppointmentServicePrice(appt, servicePriceMap);

//     barberMap.set(barberName, (barberMap.get(barberName) || 0) + 1);

//     if (appt.status === "booked" || appt.status === "done") {
//       barberRevenueMap.set(
//         barberName,
//         (barberRevenueMap.get(barberName) || 0) + price,
//       );
//     }
//   }

//   const barberText =
//     Array.from(barberMap.entries())
//       .map(([name, count]) => `- ${name}: ${count}`)
//       .join("\n") || "- אין נתונים";

//   const barberRevenueText =
//     Array.from(barberRevenueMap.entries())
//       .sort((a, b) => b[1] - a[1])
//       .map(([name, total]) => `- ${name}: ₪${total}`)
//       .join("\n") || "- אין נתונים";

//   const detailsText =
//     appointments.length > 0
//       ? appointments
//           .map((appt, i) => {
//             const barberName =
//               appt?.barberId && typeof appt.barberId === "object"
//                 ? appt.barberId.name || "-"
//                 : "-";

//             const price = getAppointmentServicePrice(appt, servicePriceMap);

//             return `${i + 1}) שעה: ${formatTimeIL(appt.startAt)}
//    לקוח: ${appt.customerName || "-"}
//    ספר: ${barberName}
//    שירות: ${appt.service || "-"}
//    מחיר: ₪${price}
//    סטטוס: ${getStatusLabel(appt.status)}`;
//           })
//           .join("\n\n")
//       : "אין תורים היום";

//   return `דוח יומי 📅
// תאריך: ${formatDateIL(targetDate)}

// סיכום תורים:
// סה"כ תורים: ${total}
// הושלמו: ${done}
// בוטלו: ${cancelled}

// סיכום כספי:
// סה"כ צפוי: ₪${expectedRevenue}

// חלוקה לפי ספר:
// ${barberText}

// הכנסה לפי ספר:
// ${barberRevenueText}

// פירוט יומי:
// ${detailsText}`;
// }
// async function buildMonthlyReport(year, monthIndex) {
//   const from = startOfMonth(year, monthIndex);
//   const to = endOfMonth(year, monthIndex);

//   const [appointments, servicePriceMap] = await Promise.all([
//     Appointment.find({
//       startAt: { $gte: from, $lte: to },
//     })
//       .sort({ startAt: 1 })
//       .populate("barberId", "name")
//       .lean(),
//     getServicePriceMap(),
//   ]);

//   const total = appointments.length;
//   const booked = appointments.filter((a) => a.status === "booked").length;
//   const done = appointments.filter((a) => a.status === "done").length;
//   const cancelled = appointments.filter((a) => a.status === "cancelled").length;
//   const noShow = appointments.filter((a) => a.status === "no_show").length;

//   const bookedRevenue = appointments
//     .filter((a) => a.status === "booked")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const doneRevenue = appointments
//     .filter((a) => a.status === "done")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const expectedRevenue = appointments
//     .filter((a) => a.status === "booked" || a.status === "done")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const cancelledRevenue = appointments
//     .filter((a) => a.status === "cancelled")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const noShowRevenue = appointments
//     .filter((a) => a.status === "no_show")
//     .reduce(
//       (sum, a) => sum + getAppointmentServicePrice(a, servicePriceMap),
//       0,
//     );

//   const barberMap = new Map();
//   const barberRevenueMap = new Map();

//   for (const appt of appointments) {
//     const barberName =
//       appt?.barberId && typeof appt.barberId === "object"
//         ? appt.barberId.name || "ללא ספר"
//         : "ללא ספר";

//     const price = getAppointmentServicePrice(appt, servicePriceMap);

//     barberMap.set(barberName, (barberMap.get(barberName) || 0) + 1);

//     if (appt.status === "booked" || appt.status === "done") {
//       barberRevenueMap.set(
//         barberName,
//         (barberRevenueMap.get(barberName) || 0) + price,
//       );
//     }
//   }

//   const barberText =
//     Array.from(barberMap.entries())
//       .sort((a, b) => b[1] - a[1])
//       .map(([name, count]) => `- ${name}: ${count}`)
//       .join("\n") || "- אין נתונים";

//   const barberRevenueText =
//     Array.from(barberRevenueMap.entries())
//       .sort((a, b) => b[1] - a[1])
//       .map(([name, total]) => `- ${name}: ₪${total}`)
//       .join("\n") || "- אין נתונים";

//   const monthLabel = new Intl.DateTimeFormat("he-IL", {
//     month: "long",
//     year: "numeric",
//   }).format(from);

//   return `דוח חודשי 📊
// חודש: ${monthLabel}

// סיכום תורים:
// סה"כ תורים: ${total}
// הושלמו: ${done}
// בוטלו: ${cancelled}

// סיכום כספי:
// סה"כ צפוי: ₪${expectedRevenue}
// סה"כ הושלם: ₪${doneRevenue}
// סה"כ בוטל: ₪${cancelledRevenue}

// חלוקה לפי ספר:
// ${barberText}

// הכנסה לפי ספר:
// ${barberRevenueText}`;
// }
// async function sendDailyReport(targetDate = new Date()) {
//   const key = targetDate.toISOString().slice(0, 10);

//   if (await alreadySent("daily", key)) {
//     console.log(`[REPORT] daily already sent: ${key}`);
//     return;
//   }

//   const message = await buildDailyReport(targetDate);
//   await sendWhatsAppToPhone(ADMIN_WHATSAPP_PHONE, message);
//   await markSent("daily", key, { date: key });

//   console.log(`[REPORT] daily sent: ${key}`);
// }

// async function sendMonthlyReport(year, monthIndex) {
//   const key = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;

//   if (await alreadySent("monthly", key)) {
//     console.log(`[REPORT] monthly already sent: ${key}`);
//     return;
//   }

//   const message = await buildMonthlyReport(year, monthIndex);
//   await sendWhatsAppToPhone(ADMIN_WHATSAPP_PHONE, message);
//   await markSent("monthly", key, { year, month: monthIndex + 1 });

//   console.log(`[REPORT] monthly sent: ${key}`);
// }

// function isLastDayOfMonth(date = new Date()) {
//   const tomorrow = new Date(date);
//   tomorrow.setDate(tomorrow.getDate() + 1);
//   return tomorrow.getMonth() !== date.getMonth();
// }

// let dailyJob = null;
// let monthlyJob = null;
// function getReportSchedulerStatus() {
//   return {
//     dailyRunning: !!dailyJob,
//     monthlyRunning: !!monthlyJob,
//   };
// }
// function startReportScheduler() {
//   if (dailyJob || monthlyJob) {
//     console.log("ℹ️ report scheduler already running");
//     return;
//   }

//   console.log("✅ report scheduler started");

//   dailyJob = cron.schedule(
//     "0 21 * * *",
//     async () => {
//       try {
//         await sendDailyReport(new Date());
//       } catch (err) {
//         console.error("Daily report error:", err.message);
//       }
//     },
//     { timezone: "Asia/Jerusalem" },
//   );

//   monthlyJob = cron.schedule(
//     "10 21 * * *",
//     async () => {
//       try {
//         const now = new Date();
//         if (!isLastDayOfMonth(now)) return;

//         await sendMonthlyReport(now.getFullYear(), now.getMonth());
//       } catch (err) {
//         console.error("Monthly report error:", err.message);
//       }
//     },
//     { timezone: "Asia/Jerusalem" },
//   );
// }

// function stopReportScheduler() {
//   if (dailyJob) {
//     dailyJob.stop();
//     dailyJob = null;
//   }

//   if (monthlyJob) {
//     monthlyJob.stop();
//     monthlyJob = null;
//   }

//   console.log("🛑 report scheduler stopped");
// }

// module.exports = {
//   startReportScheduler,
//   sendDailyReport,
//   sendMonthlyReport,
//   stopReportScheduler,
//   getReportSchedulerStatus,
// };
const cron = require("node-cron");
const Appointment = require("../models/Appointment");
const ReportDispatchLog = require("../models/ReportDispatchLog");
const { sendDailyReportTemplate, sendMonthlyReportTemplate, normalizeIsraeliPhone } = require("./sendMessageWa");
const Service = require("../models/Service");
const Barber = require("../models/Barber");
const {
  buildZonedDayRange,
  dateToZonedDateString,
  zonedDateTimeToUtc,
} = require("./timeZone");

const ADMIN_WHATSAPP_PHONE = process.env.ADMIN_WHATSAPP_PHONE || "0543596761";
const REPORT_TIMEZONE = "Asia/Jerusalem";

// Meta "accepts" messages to any well-formed number and fails delivery later,
// so a typo here silently swallows reports. Require an Israeli mobile.
function assertValidAdminPhone() {
  const normalized = normalizeIsraeliPhone(ADMIN_WHATSAPP_PHONE);
  if (!/^9725\d{8}$/.test(normalized)) {
    throw new Error(
      "ADMIN_WHATSAPP_PHONE is not a valid Israeli mobile number (expected 05XXXXXXXX)",
    );
  }
}
const DAILY_HOUR = 21;
const DAILY_MINUTE = 0;
const MONTHLY_HOUR = 21;
const MONTHLY_MINUTE = 10;
const REPORT_RETRY_CRON = "*/5 * * * *";
const DAILY_CATCHUP_DAYS = Math.max(
  2,
  Math.min(Number(process.env.DAILY_REPORT_CATCHUP_DAYS) || 14, 60),
);

function startOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

async function getServicePriceMap() {
  const services = await Service.find({}).lean();

  const map = new Map();

  for (const service of services) {
    const name = String(service?.name || "").trim();
    const nameHe = String(service?.nameHe || "").trim();
    const price = Number(service?.price || 0);

    if (name) map.set(name.toLowerCase(), price);
    if (nameHe) map.set(nameHe.toLowerCase(), price);
  }

  return map;
}

async function getBarberServicePriceMap() {
  const barbers = await Barber.find({}).select("_id barberServices").lean();
  const map = new Map();
  for (const barber of barbers) {
    for (const bs of barber.barberServices || []) {
      if (!bs.serviceId) continue;
      const key = `${String(barber._id)}:${String(bs.serviceId)}`;
      map.set(key, Number(bs.price || 0));
    }
  }
  return map;
}

function getAppointmentServicePrice(appointment, barberServicePriceMap, servicePriceMap) {
  const snapshotPrice = Number(appointment?.servicePrice || 0);
  if (snapshotPrice > 0) {
    return snapshotPrice;
  }

  const barberId = appointment?.barberId?._id ?? appointment?.barberId;
  const serviceId = appointment?.serviceId;
  if (barberId && serviceId) {
    const barberPrice = barberServicePriceMap.get(`${String(barberId)}:${String(serviceId)}`);
    if (barberPrice > 0) return barberPrice;
  }

  const serviceName = String(appointment?.service || "")
    .trim()
    .toLowerCase();

  if (!serviceName) return 0;

  return Number(servicePriceMap.get(serviceName) || 0);
}

function startOfMonth(year, monthIndex) {
  return new Date(year, monthIndex, 1, 0, 0, 0, 0);
}

function endOfMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0, 23, 59, 59, 999);
}

function formatDateIL(date) {
  return new Date(date).toLocaleDateString("he-IL");
}

function formatTimeIL(date) {
  return new Date(date).toLocaleTimeString("he-IL", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getStatusLabel(status) {
  switch (status) {
    case "booked":
      return "פעיל";
    case "done":
      return "הושלם";
    case "cancelled":
      return "בוטל";
    case "no_show":
      return "לא הגיע";
    default:
      return status || "-";
  }
}

async function alreadySent(type, key) {
  const existing = await ReportDispatchLog.findOne({
    type,
    key,
    // Rows created before status tracking were successful dispatches.
    $or: [{ status: "sent" }, { status: { $exists: false } }],
  }).lean();
  return !!existing;
}

async function getDispatchLog(type, key) {
  return ReportDispatchLog.findOne({ type, key }).lean();
}

async function markSent(type, key, meta = {}) {
  await ReportDispatchLog.findOneAndUpdate(
    { type, key },
    {
      $set: {
        type,
        key,
        sentAt: new Date(),
        status: "sent",
        lastAttemptAt: new Date(),
        lastError: "",
        meta,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

async function markAttempt(type, key, meta = {}) {
  await ReportDispatchLog.findOneAndUpdate(
    { type, key },
    {
      $set: { type, key, status: "pending", lastAttemptAt: new Date(), meta },
      $inc: { attemptCount: 1 },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );
}

async function markFailed(type, key, error, meta = {}) {
  await ReportDispatchLog.findOneAndUpdate(
    { type, key },
    {
      $set: {
        type,
        key,
        status: "failed",
        lastAttemptAt: new Date(),
        lastError: error?.message || String(error),
        meta,
      },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );
}

async function buildDailyReportData(targetDate = new Date()) {
  const key = getDateKeyInJerusalem(targetDate);
  const { dayStart: from, dayEnd: to } = buildZonedDayRange(
    key,
    REPORT_TIMEZONE,
  );

  const [appointments, activeBarbers, servicePriceMap, barberServicePriceMap] = await Promise.all([
    Appointment.find({
      startAt: { $gte: from, $lte: to },
    })
      .sort({ startAt: 1 })
      .populate("barberId", "name")
      .lean(),
    Barber.find({ isActive: true }).select("name").sort({ createdAt: 1, _id: 1 }).lean(),
    getServicePriceMap(),
    getBarberServicePriceMap(),
  ]);

  const relevantAppointments = appointments.filter(
    (appt) => appt.status === "booked" || appt.status === "done",
  );

  const barberStatsMap = new Map();

  // WhatsApp templates have a fixed number of parameters. Include every active
  // barber even on a zero-appointment day so the payload shape stays stable.
  for (const barber of activeBarbers) {
    barberStatsMap.set(barber.name || "ללא ספר", { count: 0, revenue: 0 });
  }

  for (const appt of relevantAppointments) {
    const barberName =
      appt?.barberId && typeof appt.barberId === "object"
        ? appt.barberId.name || "ללא ספר"
        : "ללא ספר";

    const price = getAppointmentServicePrice(appt, barberServicePriceMap, servicePriceMap);

    const existing = barberStatsMap.get(barberName) || { count: 0, revenue: 0 };
    barberStatsMap.set(barberName, {
      count: existing.count + 1,
      revenue: existing.revenue + price,
    });
  }

  const [year, month, day] = key.split("-");
  const dd = day;
  const mm = month;
  const yy = year.slice(-2);
  const date = `${dd}.${mm}.${yy}`;

  const barbers = Array.from(barberStatsMap.entries())
    .sort((a, b) => b[1].revenue - a[1].revenue)
    .map(([name, stats]) => ({ name, count: stats.count, revenue: stats.revenue }));

  return { date, barbers };
}

async function buildMonthlyReportData(year, monthIndex) {
  const from = startOfMonth(year, monthIndex);
  const to = endOfMonth(year, monthIndex);

  const [appointments, servicePriceMap, barberServicePriceMap] = await Promise.all([
    Appointment.find({
      startAt: { $gte: from, $lte: to },
    })
      .sort({ startAt: 1 })
      .populate("barberId", "name")
      .lean(),
    getServicePriceMap(),
    getBarberServicePriceMap(),
  ]);

  const relevantAppointments = appointments.filter(
    (appt) => appt.status === "booked" || appt.status === "done",
  );

  const barberRevenueMap = new Map();

  for (const appt of relevantAppointments) {
    const barberName =
      appt?.barberId && typeof appt.barberId === "object"
        ? appt.barberId.name || "ללא ספר"
        : "ללא ספר";

    const price = getAppointmentServicePrice(appt, barberServicePriceMap, servicePriceMap);
    barberRevenueMap.set(barberName, (barberRevenueMap.get(barberName) || 0) + price);
  }

  const totalRevenue = relevantAppointments.reduce(
    (sum, appt) => sum + getAppointmentServicePrice(appt, barberServicePriceMap, servicePriceMap),
    0,
  );

  const month = new Intl.DateTimeFormat("he-IL", {
    month: "long",
    year: "numeric",
  }).format(from);

  return {
    month,
    totalRevenue,
    norRevenue: barberRevenueMap.get("נור") || 0,
    tarakRevenue: barberRevenueMap.get("טארק") || 0,
  };
}

async function sendDailyReport(targetDate = new Date(), options = {}) {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  const force = !!options.force;
  const key = getDateKeyInJerusalem(targetDate);

  if (!force && (await alreadySent("daily", key))) {
    console.log(`[REPORT] daily already sent: ${key}`);
    return {
      sent: false,
      skipped: true,
      key,
      reason: "already_sent",
      existing: await getDispatchLog("daily", key),
    };
  }

  const reason = options.reason || "scheduled";
  console.log(`[REPORT] daily attempt: ${key} (${reason})`);
  await markAttempt("daily", key, {
    date: key,
    phone: ADMIN_WHATSAPP_PHONE,
    reason,
  });

  let reportData;
  try {
    assertValidAdminPhone();
    const previous = force ? null : await getDispatchLog("daily", key);
    let delivery = previous?.delivery;
    if (!delivery) {
      reportData = await buildDailyReportData(targetDate);
      delivery = { reportData, pages: buildDailyReportPages(reportData), sentPages: [] };
      await ReportDispatchLog.updateOne({ type: "daily", key }, { $set: { delivery } });
    } else {
      reportData = delivery.reportData;
    }
    if (!backgroundJobsEnabled()) return jobsDisabledResult();
    const metaResponse = await sendDailyReportTemplate(
      ADMIN_WHATSAPP_PHONE,
      reportData,
      {
        pages: delivery.pages,
        sentPages: delivery.sentPages,
        onPageSent: async (index) => {
          await ReportDispatchLog.updateOne(
            { type: "daily", key },
            { $addToSet: { "delivery.sentPages": index } },
          );
        },
      },
    );
    if (metaResponse?.skipped) return metaResponse;
    await markSent("daily", key, {
      date: key,
      phone: ADMIN_WHATSAPP_PHONE,
      reportData,
      metaResponse,
      forced: force,
      reason,
    });

    console.log(`[REPORT] daily sent: ${key}`);
    return { sent: true, skipped: false, key, metaResponse };
  } catch (error) {
    await markFailed("daily", key, error, {
      date: key,
      phone: ADMIN_WHATSAPP_PHONE,
      reason,
      reportData: reportData || null,
    }).catch((logError) =>
      console.error(
        `[REPORT] could not persist failure for ${key}:`,
        logError?.message || logError,
      ),
    );
    console.error(`[REPORT] daily FAILED: ${key} (${reason})`, {
      message: error?.message || String(error),
      stack: error?.stack || null,
      // Do not log customer/phone or financial report contents.
    });
    throw error;
  }
}

async function sendMonthlyReport(year, monthIndex) {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  const key = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;

  if (await alreadySent("monthly", key)) {
    console.log(`[REPORT] monthly already sent: ${key}`);
    return;
  }

  assertValidAdminPhone();
  const reportData = await buildMonthlyReportData(year, monthIndex);
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  const metaResponse = await sendMonthlyReportTemplate(
    ADMIN_WHATSAPP_PHONE,
    reportData,
  );
  await markSent("monthly", key, {
    year,
    month: monthIndex + 1,
    phone: ADMIN_WHATSAPP_PHONE,
    reportData,
    metaResponse,
  });

  console.log(`[REPORT] monthly sent: ${key}`);
}

function isLastDayOfMonth(date = new Date()) {
  const tomorrow = new Date(date);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return tomorrow.getMonth() !== date.getMonth();
}

function getJerusalemNowParts() {
  const now = new Date();

  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(now);

  const get = (type) => parts.find((p) => p.type === type)?.value || "";

  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
  };
}

function hasReachedDailySendTime() {
  const now = getJerusalemNowParts();
  if (now.hour > DAILY_HOUR) return true;
  if (now.hour === DAILY_HOUR && now.minute >= DAILY_MINUTE) return true;
  return false;
}

function hasReachedMonthlySendTime() {
  const now = getJerusalemNowParts();
  if (now.hour > MONTHLY_HOUR) return true;
  if (now.hour === MONTHLY_HOUR && now.minute >= MONTHLY_MINUTE) return true;
  return false;
}

function getTodayKeyInJerusalem() {
  return getDateKeyInJerusalem(new Date());
}

function getDateKeyInJerusalem(date) {
  return dateToZonedDateString(date, REPORT_TIMEZONE);
}

function shiftDateKey(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function getCurrentMonthKeyInJerusalem() {
  const now = getJerusalemNowParts();
  return {
    year: now.year,
    monthIndex: now.month - 1,
    key: `${now.year}-${String(now.month).padStart(2, "0")}`,
  };
}

async function runMissedReportsCatchup() {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  const todayKey = getTodayKeyInJerusalem();

  const tryDaily = async (dateKey, reason) => {
    try {
      await sendDailyReport(
        zonedDateTimeToUtc(dateKey, "12:00:00", REPORT_TIMEZONE),
        { reason },
      );
    } catch (error) {
      console.error(`[REPORT] catch-up attempt failed for ${dateKey}:`, error?.message || error);
    }
  };

  // Scan a rolling window instead of checking only yesterday. This recovers
  // every missed day after a multi-day outage/sleep. Each date is independent,
  // so one failed WhatsApp request never prevents later dates from being tried.
  const firstOffset = hasReachedDailySendTime() ? 0 : 1;
  for (let offset = DAILY_CATCHUP_DAYS - 1; offset >= firstOffset; offset -= 1) {
    if (!backgroundJobsEnabled()) return jobsDisabledResult();
    const dateKey = shiftDateKey(todayKey, -offset);
    try {
      if (await alreadySent("daily", dateKey)) continue;
      console.log(`[REPORT] catch-up daily send for ${dateKey}`);
      await tryDaily(dateKey, offset === 0 ? "catchup_today" : "catchup_missed_day");
    } catch (error) {
      console.error(
        `[REPORT] could not inspect/dispatch catch-up for ${dateKey}:`,
        error?.message || error,
      );
    }
  }

  try {
    const monthInfo = getCurrentMonthKeyInJerusalem();
    const now = getJerusalemNowParts();
    const todayForMonthCheck = new Date(monthInfo.year, monthInfo.monthIndex, now.day, 12, 0, 0, 0);
    if (isLastDayOfMonth(todayForMonthCheck) && hasReachedMonthlySendTime() && !(await alreadySent("monthly", monthInfo.key))) {
      console.log(`[REPORT] catch-up monthly send for ${monthInfo.key}`);
      await sendMonthlyReport(monthInfo.year, monthInfo.monthIndex);
    }
  } catch (err) {
    console.error("[REPORT] monthly catch-up error:", err?.message || err);
  }
}

let dailyJob = null;
let monthlyJob = null;
let retryJob = null;
let catchupRunning = false;

async function safelyRunMissedReportsCatchup() {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  if (catchupRunning) return;
  catchupRunning = true;
  try {
    await runMissedReportsCatchup();
  } finally {
    catchupRunning = false;
  }
}

function getReportSchedulerStatus() {
  return {
    backgroundJobsEnabled: backgroundJobsEnabled(),
    dailyRunning: !!dailyJob,
    monthlyRunning: !!monthlyJob,
    retryRunning: !!retryJob,
  };
}

async function startReportScheduler() {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  if (dailyJob || monthlyJob || retryJob) {
    console.log("ℹ️ report scheduler already running");
    return;
  }

  console.log("✅ report scheduler started");

  dailyJob = cron.schedule(
    "0 21 * * *",
    async () => {
      try {
        await safelyRunMissedReportsCatchup();
      } catch (err) {
        console.error("Daily report error:", err.message);
      }
    },
    { timezone: REPORT_TIMEZONE },
  );

  // Check every 5 minutes for missed/failed dispatches. The dispatch log keeps
  // successful reports idempotent, so this only sends again when a report is absent.
  retryJob = cron.schedule(
    REPORT_RETRY_CRON,
    () => {
      safelyRunMissedReportsCatchup().catch((err) =>
        console.error("Report retry error:", err.message),
      );
    },
    { timezone: REPORT_TIMEZONE },
  );

  monthlyJob = cron.schedule(
    "10 21 * * *",
    async () => {
      try {
        const now = new Date();
        if (!isLastDayOfMonth(now)) return;
        await sendMonthlyReport(now.getFullYear(), now.getMonth());
      } catch (err) {
        console.error("Monthly report error:", err.message);
      }
    },
    { timezone: REPORT_TIMEZONE },
  );

  // Register recurring jobs before network/database catch-up work so a slow
  // WhatsApp call cannot make the process miss the scheduled minute.
  void safelyRunMissedReportsCatchup().catch((error) =>
    console.error("[REPORT] startup catch-up failed:", error?.message || error),
  );
}

function stopReportScheduler() {
  if (dailyJob) {
    dailyJob.stop();
    dailyJob = null;
  }

  if (monthlyJob) {
    monthlyJob.stop();
    monthlyJob = null;
  }

  if (retryJob) {
    retryJob.stop();
    retryJob = null;
  }

  console.log("🛑 report scheduler stopped");
}

module.exports = {
  startReportScheduler,
  sendDailyReport,
  sendMonthlyReport,
  stopReportScheduler,
  getReportSchedulerStatus,
};
