const { backgroundJobsEnabled, jobsDisabledResult } = require("../config/backgroundJobs");
const cron = require("node-cron");
const Appointment = require("../models/Appointment");
const Barber = require("../models/Barber");
const { sendReminderTemplate } = require("./sendMessageWa");

const REMINDER_WINDOW_MS = 2 * 60 * 60 * 1000;
const ACTIVE_STATUSES = ["booked"];
const TIMEZONE = "Asia/Jerusalem";

let reminderJob = null;
let reminderRunInProgress = false;

function shouldSendCustomerReminder(appointment, now = new Date()) {
  const startAt = new Date(appointment?.startAt);
  if (Number.isNaN(startAt.getTime())) return false;

  const reminderDueAt = new Date(startAt.getTime() - REMINDER_WINDOW_MS);
  const createdAt = appointment?.createdAt
    ? new Date(appointment.createdAt)
    : null;

  if (createdAt && createdAt.getTime() > reminderDueAt.getTime()) {
    return false;
  }

  const nowTime = new Date(now).getTime();
  return nowTime >= reminderDueAt.getTime() && nowTime < startAt.getTime();
}

function formatReminderDateTime(startAt) {
  const date = new Date(startAt);

  const dayOfWeek = new Intl.DateTimeFormat("he-IL", {
    timeZone: TIMEZONE,
    weekday: "long",
  }).format(date);

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  const formattedDate = `${dayOfWeek}, ${get("day")}.${get("month")}.${get("year")}`;

  const time = new Intl.DateTimeFormat("he-IL", {
    timeZone: TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);

  return { date: formattedDate, time };
}

async function buildReminderParams(appointment) {
  const { date, time } = formatReminderDateTime(appointment.startAt);
  const customerName = appointment.customerName || "לקוח";
  const service = appointment.service || "-";

  let barberName = "-";
  if (appointment.barberId) {
    const barber = await Barber.findById(appointment.barberId)
      .select("name phone")
      .lean();
    const barberPhone = String(barber?.phone || "").trim();
    barberName = barberPhone
      ? `${barber?.name || "-"} · ${barberPhone}`
      : barber?.name || "-";
  }

  return { customerName, barberName, service, date, time };
}

async function sendDueCustomerReminders() {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  if (reminderRunInProgress) return;
  reminderRunInProgress = true;

  try {
    const now = new Date();
    const reminderUntil = new Date(now.getTime() + REMINDER_WINDOW_MS);

    const appointments = await Appointment.find({
      phone: { $ne: "" },
      status: { $in: ACTIVE_STATUSES },
      startAt: { $gt: now, $lte: reminderUntil },
    })
      .select(
        "_id barberId startAt customerName phone service bookingCode status customerReminderForStartAt createdAt",
      )
      .lean();

    for (const appointment of appointments) {
      if (!backgroundJobsEnabled()) return jobsDisabledResult();
      const startTime = new Date(appointment.startAt).getTime();
      const reminderForStartTime = appointment.customerReminderForStartAt
        ? new Date(appointment.customerReminderForStartAt).getTime()
        : null;

      if (reminderForStartTime === startTime) continue;
      if (!shouldSendCustomerReminder(appointment, now)) continue;

      const liveAppointment = await Appointment.findOne({
        _id: appointment._id,
        status: { $in: ACTIVE_STATUSES },
        startAt: appointment.startAt,
      })
        .select(
          "_id barberId startAt customerName phone service bookingCode status createdAt",
        )
        .lean();

      if (!liveAppointment?.phone) continue;
      if (!shouldSendCustomerReminder(liveAppointment, now)) continue;

      const params = await buildReminderParams(liveAppointment);
      if (!backgroundJobsEnabled()) return jobsDisabledResult();
      await sendReminderTemplate(liveAppointment.phone, params);

      await Appointment.updateOne(
        {
          _id: liveAppointment._id,
          status: { $in: ACTIVE_STATUSES },
          startAt: liveAppointment.startAt,
        },
        {
          $set: {
            customerReminderSentAt: new Date(),
            customerReminderForStartAt: liveAppointment.startAt,
          },
        },
      );
    }
  } catch (error) {
    console.error("sendDueCustomerReminders error:", error);
  } finally {
    reminderRunInProgress = false;
  }
}

function startCustomerReminderScheduler() {
  if (!backgroundJobsEnabled()) return jobsDisabledResult();
  if (reminderJob) {
    console.log("Customer reminder scheduler already running");
    return;
  }

  reminderJob = cron.schedule("* * * * *", () => {
    sendDueCustomerReminders();
  });

  console.log("Customer reminder scheduler started");
}

function stopCustomerReminderScheduler() {
  if (!reminderJob) return;
  reminderJob.stop();
  reminderJob = null;
  console.log("Customer reminder scheduler stopped");
}

module.exports = {
  getCustomerReminderSchedulerStatus: () => ({ running: !!reminderJob }),
  sendDueCustomerReminders,
  shouldSendCustomerReminder,
  startCustomerReminderScheduler,
  stopCustomerReminderScheduler,
};
