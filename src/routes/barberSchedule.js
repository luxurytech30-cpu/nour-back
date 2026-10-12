const router = require("express").Router();
const Barber = require("../models/Barber");
const { requireAuth } = require("../middleware/auth");
const {
  requireAdmin,
  getMainAdminStatusForUser,
  getAuthorizedBarberId,
} = require("../middleware/admin");

// -------- helpers ----------
const ok = (data) => ({ success: true, data });
const fail = (message) => ({ success: false, error: message });

const isTime = (t) => typeof t === "string" && /^\d{2}:\d{2}$/.test(t);
const isDate = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);

function normalizeRanges(ranges) {
  const arr = Array.isArray(ranges) ? ranges : [];
  return arr.map((r) => {
    const start = r?.start || r?.startTime;
    const end = r?.end || r?.endTime;

    if (!isTime(start) || !isTime(end)) {
      throw new Error("Invalid time format HH:mm");
    }

    return {
      start,
      end,
      ...(r?.note ? { note: String(r.note) } : {}),
    };
  });
}

function normalizeMap(mapLike) {
  const out = {};
  const src = mapLike || {};
  for (const k of Object.keys(src)) {
    const day = String(k);
    if (!/^[0-6]$/.test(day)) continue;
    out[day] = normalizeRanges(src[k]);
  }
  return out;
}

function upsertOverride(overrides = [], patch) {
  const next = Array.isArray(overrides) ? [...overrides] : [];
  const idx = next.findIndex((x) => x.date === patch.date);

  if (idx >= 0) next[idx] = { ...next[idx], ...patch };
  else next.push(patch);

  return next.sort((a, b) => a.date.localeCompare(b.date));
}

function getDefaultWeeklyHours() {
  return {
    0: [{ start: "09:00", end: "18:00" }],
    1: [{ start: "09:00", end: "18:00" }],
    2: [{ start: "09:00", end: "18:00" }],
    3: [{ start: "09:00", end: "18:00" }],
    4: [{ start: "09:00", end: "18:00" }],
    5: [{ start: "09:00", end: "14:00" }],
    6: [{ start: "09:00", end: "18:00" }],
  };
}

function getDefaultWeeklyBreaks() {
  return {
    0: [{ start: "13:00", end: "13:30" }],
    1: [{ start: "13:00", end: "13:30" }],
    2: [{ start: "13:00", end: "13:30" }],
    3: [{ start: "13:00", end: "13:30" }],
    4: [{ start: "13:00", end: "13:30" }],
    5: [],
    6: [{ start: "13:00", end: "13:30" }],
  };
}

async function requireScheduleAccess(req, res, next) {
  try {
    const isMainAdmin = await getMainAdminStatusForUser(req.user);
    if (isMainAdmin) return next();

    const ownBarberId = await getAuthorizedBarberId(req);
    if (
      ownBarberId &&
      String(ownBarberId) === String(req.params.barberId || "")
    ) {
      return next();
    }

    return res.status(403).json(fail("You can only manage your own schedule"));
  } catch (error) {
    console.error("requireScheduleAccess error:", error);
    return res.status(500).json(fail("Failed to check schedule permissions"));
  }
}

// ---------- PUBLIC READ ----------
router.get("/:barberId", async (req, res) => {
  try {
    const b = await Barber.findById(req.params.barberId).lean();
    if (!b) return res.status(404).json(fail("Barber not found"));

    res.json(
      ok({
        barberId: b._id,
        timezone: b.timezone,
        slotMinutes: b.slotMinutes,
        bookingDaysAhead: b.bookingDaysAhead ?? 5,
        minimumBookingNoticeHours: b.minimumBookingNoticeHours ?? 0,
        weeklyHours: b.weeklyHours || {},
        weeklyBreaks: b.weeklyBreaks || {},
        overrides: b.overrides || [],
      }),
    );
  } catch (e) {
    res.status(500).json(fail(e.message));
  }
});

// ---------- ADMIN: set weekly hours ----------
router.put(
  "/:barberId/weekly-hours",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const weeklyHours = normalizeMap(req.body.weeklyHours);
      const b = await Barber.findByIdAndUpdate(
        req.params.barberId,
        { $set: { weeklyHours } },
        { new: true },
      ).lean();

      if (!b) return res.status(404).json(fail("Barber not found"));
      res.json(ok(b.weeklyHours));
    } catch (e) {
      res.status(400).json(fail(e.message));
    }
  },
);

// ---------- ADMIN: set weekly breaks ----------
router.put(
  "/:barberId/weekly-breaks",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const weeklyBreaks = normalizeMap(req.body.weeklyBreaks);
      const b = await Barber.findByIdAndUpdate(
        req.params.barberId,
        { $set: { weeklyBreaks } },
        { new: true },
      ).lean();

      if (!b) return res.status(404).json(fail("Barber not found"));
      res.json(ok(b.weeklyBreaks));
    } catch (e) {
      res.status(400).json(fail(e.message));
    }
  },
);

// ---------- ADMIN: set FULL weekly schedule ----------
router.put(
  "/:barberId/weekly-schedule",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const weeklyHours = normalizeMap(req.body.weeklyHours || {});
      const weeklyBreaks = normalizeMap(req.body.weeklyBreaks || {});
      const slotMinutes = Number(req.body.slotMinutes || 30);
      const timezone = String(req.body.timezone || "Asia/Jerusalem");
      const bookingPolicy = {};
      if ('bookingDaysAhead' in req.body) {
        const n = Number(req.body.bookingDaysAhead);
        if (!Number.isInteger(n) || n < 1 || n > 365) return res.status(400).json(fail('Booking days must be between 1 and 365'));
        bookingPolicy.bookingDaysAhead = n;
      }
      if ('minimumBookingNoticeHours' in req.body) {
        const n = Number(req.body.minimumBookingNoticeHours);
        if (!Number.isFinite(n) || n < 0 || n > 8760) return res.status(400).json(fail('Notice hours must be between 0 and 8760'));
        bookingPolicy.minimumBookingNoticeHours = n;
      }

      if (!Number.isFinite(slotMinutes) || slotMinutes <= 0) {
        return res
          .status(400)
          .json(fail("slotMinutes must be a positive number"));
      }

      const barber = await Barber.findByIdAndUpdate(
        req.params.barberId,
        {
          $set: {
            weeklyHours,
            weeklyBreaks,
            ...bookingPolicy,
            slotMinutes,
            timezone,
          },
        },
        { new: true },
      ).lean();

      if (!barber) return res.status(404).json(fail("Barber not found"));

      res.json(
        ok({
          barberId: barber._id,
          weeklyHours: barber.weeklyHours || {},
          weeklyBreaks: barber.weeklyBreaks || {},
          slotMinutes: barber.slotMinutes,
          timezone: barber.timezone,
          overrides: barber.overrides || [],
        }),
      );
    } catch (e) {
      res.status(400).json(fail(e.message));
    }
  },
);

// ---------- ADMIN: reset default schedule ----------
router.put(
  "/:barberId/reset-default-schedule",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const barber = await Barber.findByIdAndUpdate(
        req.params.barberId,
        {
          $set: {
            weeklyHours: getDefaultWeeklyHours(),
            weeklyBreaks: getDefaultWeeklyBreaks(),
            slotMinutes: 30,
            timezone: "Asia/Jerusalem",
          },
        },
        { new: true },
      ).lean();

      if (!barber) return res.status(404).json(fail("Barber not found"));

      res.json(
        ok({
          barberId: barber._id,
          weeklyHours: barber.weeklyHours || {},
          weeklyBreaks: barber.weeklyBreaks || {},
          slotMinutes: barber.slotMinutes,
          timezone: barber.timezone,
          overrides: barber.overrides || [],
        }),
      );
    } catch (e) {
      res.status(500).json(fail(e.message));
    }
  },
);

// ---------- ADMIN: block a full date ----------
router.post(
  "/:barberId/block-date",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const { date, note = "" } = req.body;
      if (!isDate(date)) {
        return res.status(400).json(fail("date must be YYYY-MM-DD"));
      }

      const barber = await Barber.findById(req.params.barberId);
      if (!barber) return res.status(404).json(fail("Barber not found"));

      barber.overrides = upsertOverride(barber.overrides, {
        date,
        isClosed: true,
        hours: [],
        breaks: [],
        note,
      });

      await barber.save();
      res.json(ok(barber.overrides));
    } catch (e) {
      res.status(500).json(fail(e.message));
    }
  },
);

// ---------- ADMIN: set custom hours/breaks for a specific date ----------
router.post(
  "/:barberId/override-date",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const {
        date,
        isClosed = false,
        hours = [],
        breaks = [],
        note = "",
      } = req.body;

      if (!isDate(date)) {
        return res.status(400).json(fail("date must be YYYY-MM-DD"));
      }

      const patch = {
        date,
        isClosed: !!isClosed,
        hours: normalizeRanges(hours),
        breaks: normalizeRanges(breaks),
        note: String(note || ""),
      };

      const barber = await Barber.findById(req.params.barberId);
      if (!barber) return res.status(404).json(fail("Barber not found"));

      barber.overrides = upsertOverride(barber.overrides, patch);
      await barber.save();

      res.json(ok(barber.overrides));
    } catch (e) {
      res.status(400).json(fail(e.message));
    }
  },
);

// ---------- ADMIN: remove override ----------
router.delete(
  "/:barberId/override-date/:date",
  requireAuth,
  requireAdmin,
  requireScheduleAccess,
  async (req, res) => {
    try {
      const date = req.params.date;
      if (!isDate(date)) {
        return res.status(400).json(fail("date must be YYYY-MM-DD"));
      }

      const barber = await Barber.findById(req.params.barberId);
      if (!barber) return res.status(404).json(fail("Barber not found"));

      barber.overrides = (barber.overrides || []).filter(
        (o) => o.date !== date,
      );

      await barber.save();
      res.json(ok(barber.overrides));
    } catch (e) {
      res.status(500).json(fail(e.message));
    }
  },
);

module.exports = router;
