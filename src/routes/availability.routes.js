const { MAIN_SERVICE_ID, mainServiceDuration, dynamicSlots } = require("../utils/slotPacking");
const router = require("express").Router();
const {validateBookingPolicy}=require("../utils/bookingPolicy");
const {zonedDateTimeToUtc}=require("../utils/timeZone");
const Barber = require("../models/Barber");
const Appointment = require("../models/Appointment");
const { resolveBarberServiceSelection } = require("../utils/barberServices");
const { getDaySchedule, rangesToMinutes } = require("../utils/schedule");
const {
  DEFAULT_TIME_ZONE,
  buildZonedDayRange,
  dateToZonedMinutes,
  getSafeTimeZone,
} = require("../utils/timeZone");
const fail = (message) => ({ success: false, error: message });
const ok = (data) => ({ success: true, data });

const isDate = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);

function minToTime(m) {
  const hh = String(Math.floor(m / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function subtractRanges(base, blocks) {
  let result = [...base];

  for (const [bs, be] of blocks) {
    const next = [];

    for (const [s, e] of result) {
      if (be <= s || bs >= e) {
        next.push([s, e]);
      } else {
        if (bs > s) next.push([s, bs]);
        if (be < e) next.push([be, e]);
      }
    }

    result = next;
  }

  return result;
}

function makeSlots(openRanges, reservationMinutes, stepMinutes = reservationMinutes) {
  const slots = [];
  const duration = Number(reservationMinutes || 30);
  const step = Number(stepMinutes || duration);

  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(step) ||
    step <= 0
  ) return slots;

  for (const [s, e] of openRanges) {
    let t = s;

    while (t + duration <= e) {
      slots.push({
        start: minToTime(t),
        end: minToTime(t + duration),
      });
      t += step;
    }
  }

  return slots;
}

async function buildBarberAvailability(barber, date, serviceId = null) {
  const slotMinutes = Number(barber.slotMinutes || 30);
  let reservationMinutes = mainServiceDuration(barber);
  let shortestServiceMinutes = 0;
  serviceId = serviceId || (barber.barberServices?.some(item => String(item.serviceId) === MAIN_SERVICE_ID) ? MAIN_SERVICE_ID : null);
  const timeZone = getSafeTimeZone(barber.timezone || DEFAULT_TIME_ZONE);

  if (serviceId) {
    try {
      const resolvedService = await resolveBarberServiceSelection({
        barberId: barber._id,
        serviceId,
        barber,
        includeShortestDuration: true,
      });
      reservationMinutes = Number(resolvedService.durationMin || slotMinutes);
      shortestServiceMinutes = resolvedService.shortestDurationMin;
    } catch (error) {
      return {
        barberId: String(barber._id),
        barberName: barber.name || "",
        slotMinutes,
        slots: [],
      };
    }
  }

  // Availability and the final appointment write must use exactly the same
  // schedule resolution. This is especially important for /any/all: each
  // barber's breaks are removed before that barber is attached to a slot.
  const { isClosed, hours, breaks } = getDaySchedule(barber, date);

  if (isClosed) {
    return {
      barberId: String(barber._id),
      barberName: barber.name || "",
      slotMinutes,
      slots: [],
    };
  }

  const openRanges = rangesToMinutes(hours);
  const breakRanges = rangesToMinutes(breaks);

  const { dayStart, dayEnd } = buildZonedDayRange(date, timeZone);

  const booked = await Appointment.find({
    barberId: barber._id,
    status: { $ne: "cancelled" },
    startAt: { $lte: dayEnd },
    endAt: { $gt: dayStart },
  })
    .select("startAt endAt")
    .lean();

  const bookedRanges = booked.map((a) => {
    return [new Date(a.startAt) < dayStart ? 0 : dateToZonedMinutes(a.startAt, timeZone),
      new Date(a.endAt) > dayEnd ? 1440 : dateToZonedMinutes(a.endAt, timeZone)];
  });

  const freeRanges = subtractRanges(openRanges, [
    ...breakRanges,
    ...bookedRanges,
  ]);

  const now = new Date();
  const slots = dynamicSlots(freeRanges, reservationMinutes, {
    appointmentStarts: new Set(bookedRanges.map(([start]) => start)),
    shortestServiceMinutes,
  })
    .map(({ start, end }) => ({ start: minToTime(start), end: minToTime(end) }))
    .filter(({ start }) => validateBookingPolicy(barber, zonedDateTimeToUtc(date, start, timeZone), now).ok);

  return {
    barberId: String(barber._id),
    barberName: barber.name || "",
    slotMinutes,
    reservationMinutes,
    slots,
  };
}

// GET /api/availability/any/all?date=YYYY-MM-DD
router.get("/any/all", async (req, res) => {
  try {
    const { date, serviceId = "" } = req.query;

    if (!isDate(date)) {
      return res.status(400).json(fail("date must be YYYY-MM-DD"));
    }

    const barbers = await Barber.find({ isActive: true }).lean();

    if (!barbers.length) {
      return res.json(ok({ date, slotMinutes: 30, slots: [] }));
    }

    const allAvailability = await Promise.all(
      barbers.map((barber) =>
        buildBarberAvailability(barber, date, String(serviceId || "").trim() || null),
      ),
    );

    const slotMap = new Map();

    for (const barberAvailability of allAvailability) {
      for (const slot of barberAvailability.slots) {
        const key = `${slot.start}-${slot.end}`;

        if (!slotMap.has(key)) {
          slotMap.set(key, {
            start: slot.start,
            end: slot.end,
            barbers: [],
          });
        }

        slotMap.get(key).barbers.push({
          _id: barberAvailability.barberId,
          name: barberAvailability.barberName,
        });
      }
    }

    const slots = Array.from(slotMap.values()).sort((a, b) =>
      a.start.localeCompare(b.start),
    );

    res.json(
      ok({
        date,
        slotMinutes: 30,
        slots,
      }),
    );
  } catch (e) {
    res.status(500).json(fail(e.message));
  }
});

// GET /api/availability/:barberId?date=YYYY-MM-DD
router.get("/:barberId", async (req, res) => {
  try {
    const { barberId } = req.params;
    const { date, serviceId = "" } = req.query;

    if (!isDate(date)) {
      return res.status(400).json(fail("date must be YYYY-MM-DD"));
    }

    const barber = await Barber.findById(barberId).lean();
    if (!barber) {
      return res.status(404).json(fail("Barber not found"));
    }

    const availability = await buildBarberAvailability(
      barber,
      date,
      String(serviceId || "").trim() || null,
    );

    res.json(
      ok({
        date,
        barberId,
        slotMinutes: availability.slotMinutes,
        reservationMinutes: availability.reservationMinutes,
        slots: availability.slots,
      }),
    );
  } catch (e) {
    res.status(500).json(fail(e.message));
  }
});

router._private = {
  makeSlots,
  rangesToMinutes,
  subtractRanges,
};

module.exports = router;
