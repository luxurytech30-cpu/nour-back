const { backgroundJobsEnabled, jobsDisabledResult } = require("../config/backgroundJobs");
const router = require("express").Router();
const { requireAuth } = require("../middleware/auth");
const {
  stopReportScheduler,
  startReportScheduler,
  sendDailyReport,
  sendMonthlyReport,
  getReportSchedulerStatus,
} = require("../utils/reportScheduler");
const ReportDispatchLog = require("../models/ReportDispatchLog");
const { zonedDateTimeToUtc } = require("../utils/timeZone");
const { getCustomerReminderSchedulerStatus } = require("../utils/customerReminderScheduler");

router.get("/status", (req, res) => {
  res.json({
    ok: true,
    scheduler: {
      ...getReportSchedulerStatus(),
      customerReminderRunning: getCustomerReminderSchedulerStatus().running,
    },
  });
});

router.get("/stop", (req, res) => {
  stopReportScheduler();
  res.json({ ok: true, message: "Report scheduler stopped" });
});

router.get("/start", async (req, res) => {
  if (!backgroundJobsEnabled()) return res.status(503).json(jobsDisabledResult());
  await startReportScheduler();
  res.json({ ok: true, message: "Report scheduler started" });
});

router.get("/daily", async (req, res) => {
  if (!backgroundJobsEnabled()) return res.status(503).json(jobsDisabledResult());
  try {
    const force = req.query.force === "1" || req.query.force === "true";
    const date = typeof req.query.date === "string" ? req.query.date : "";
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? zonedDateTimeToUtc(date, "12:00:00", "Asia/Jerusalem")
      : new Date();

    const result = await sendDailyReport(targetDate, {
      force,
      reason: force ? "manual_force" : "manual",
    });

    res.json({
      ok: true,
      message: result.sent
        ? "Daily report sent"
        : "Daily report was already marked as sent",
      result,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
});

router.get("/daily/logs", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 14), 60);
    const logs = await ReportDispatchLog.find({ type: "daily" })
      .sort({ key: -1, sentAt: -1 })
      .limit(limit)
      .lean();

    res.json({
      ok: true,
      logs: logs.map((log) => ({
        key: log.key,
        status: log.status || "sent",
        sentAt: log.sentAt,
        lastAttemptAt: log.lastAttemptAt,
        attemptCount: log.attemptCount || 0,
        lastError: log.lastError || "",
        phone: log.meta?.phone,
        forced: !!log.meta?.forced,
        reason: log.meta?.reason || "",
        metaMessageId: log.meta?.metaResponse?.messages?.[0]?.id || "",
        metaStatus:
          log.meta?.metaResponse?.messages?.[0]?.message_status ||
          log.meta?.metaResponse?.messages?.[0]?.status ||
          "",
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
});

router.get("/monthly", async (_req, res) => {
  if (!backgroundJobsEnabled()) return res.status(503).json(jobsDisabledResult());
  try {
    const now = new Date();
    await sendMonthlyReport(now.getFullYear(), now.getMonth());
    res.json({ ok: true, message: "Monthly report sent" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
