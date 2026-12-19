const router = require("express").Router();
const crypto = require("crypto");
const { performance } = require("node:perf_hooks");
const { recordStage } = require("../middleware/performance");
const Appointment = require("../models/Appointment");
const {validateBookingPolicy}=require("../utils/bookingPolicy");
const Barber = require("../models/Barber");
const Customer = require("../models/Customer");
const BarberBookingLock = require("../models/BarberBookingLock");
const { requireAuth, optionalAuth } = require("../middleware/auth");
const {
  getMainAdminStatusForUser,
  getAuthorizedBarberId,
} = require("../middleware/admin");
const { validateAppointmentAgainstSchedule } = require("../utils/schedule");
const {
  sendWhatsAppToPhone,
  normalizeIsraeliPhone,
  sendAppointmentSuccessTemplate,
  sendAppointmentEditTemplate,
  sendAppointmentCancelTemplate,
} = require("../utils/sendMessageWa");
const { processWaitlistForBarberDate } = require("../utils/processWaitlist");
const { sendPushToRelevantAdmins } = require("../utils/sendPushToAdmins");
const {
  normalizeCustomerPhone,
  toLocalCustomerPhone,
  upsertCustomer,
} = require("../utils/customerStore");
const { resolveBarberServiceSelection } = require("../utils/barberServices");
const {
  applyPaymentBlock,
  buildBlockedMessage,
  buildUnblockUpdate,
  serializePaymentBlock,
} = require("../utils/customerBlock");
const {
  BLOCKING_BARBER_STATUSES,
  BLOCKING_CUSTOMER_STATUSES,
  buildBarberOverlapQuery,
  buildCustomerFutureAppointmentQuery,
} = require("../utils/appointmentRules");
const { DEFAULT_TIME_ZONE, dateToZonedDateString, buildZonedDayRange, zonedDateTimeToUtc } = require("../utils/timeZone");

const isAdmin = (req) => req.user?.role === "admin";
const ADMIN_WHATSAPP_PHONE = process.env.ADMIN_WHATSAPP_PHONE || "0543596761";

async function canAdminAccessBarber(req, barberId) {
  if (!isAdmin(req)) return false;
  if (await getMainAdminStatusForUser(req.user)) return true;

  const ownBarberId = await getAuthorizedBarberId(req);
  return !!ownBarberId && String(ownBarberId) === String(barberId || "");
}

function generateManageToken() {
  return crypto.randomBytes(32).toString("hex");
}

function generateBookingCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

function createHttpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function getReservationMinutesForResolvedService(resolvedService) {
  const serviceDurationMin = Number(resolvedService?.durationMin || 0);
  if (Number.isFinite(serviceDurationMin) && serviceDurationMin > 0) {
    return serviceDurationMin;
  }

  const barberSlotMinutes = Number(resolvedService?.barber?.slotMinutes || 0);
  if (Number.isFinite(barberSlotMinutes) && barberSlotMinutes > 0) {
    return barberSlotMinutes;
  }

  return 30;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withSingleBarberLock(barberId, work) {
  const normalizedBarberId =
    typeof barberId === "object" && barberId?._id
      ? String(barberId._id)
      : String(barberId || "");

  if (!normalizedBarberId) {
    throw createHttpError(400, "Barber is required");
  }

  const ownerToken = crypto.randomBytes(16).toString("hex");
  const startedAt = Date.now();

  while (true) {
    try {
      await BarberBookingLock.create({
        barberId: normalizedBarberId,
        ownerToken,
        expiresAt: new Date(Date.now() + 15000),
      });
      break;
    } catch (error) {
      if (error?.code !== 11000) {
        throw error;
      }

      await BarberBookingLock.deleteOne({
        barberId: normalizedBarberId,
        expiresAt: { $lte: new Date() },
      });

      if (Date.now() - startedAt > 5000) {
        throw createHttpError(
          409,
          "מישהו בדיוק תופס את התור הזה עכשיו. נסה שוב בעוד רגע.",
        );
      }

      await sleep(80);
    }
  }

  recordStage("booking_lock_wait", Date.now() - startedAt);
  const workStart = performance.now();
  try {
    return await work();
  } finally {
    recordStage("booking_critical", performance.now() - workStart);
    await BarberBookingLock.deleteOne({
      barberId: normalizedBarberId,
      ownerToken,
    }).catch((error) =>
      console.error("Failed to release barber booking lock:", error.message),
    );
  }
}

async function withBarberLocks(barberIds, work) {
  const uniqueBarberIds = [
    ...new Set(barberIds.map((id) => String(id || "")).filter(Boolean)),
  ].sort();

  const run = async (index) => {
    if (index >= uniqueBarberIds.length) {
      return work();
    }

    return withSingleBarberLock(uniqueBarberIds[index], () => run(index + 1));
  };

  return run(0);
}

function serializePublicAppointment(appointment) {
  return {
    _id: appointment._id,
    barberId: appointment.barberId,
    startAt: appointment.startAt,
    endAt: appointment.endAt,
    customerName: appointment.customerName,
    phone: appointment.phone,
    serviceId: appointment.serviceId || null,
    service: appointment.service,
    serviceDurationMin: appointment.serviceDurationMin || 0,
    servicePrice: appointment.servicePrice || 0,
    notes: appointment.notes,
    status: appointment.status,
    bookingCode: appointment.bookingCode,
    manageToken: appointment.manageToken,
    canManage: canClientManageAppointment(appointment),
    cutoffMinutes: appointment.clientEditCutoffMinutes,
  };
}

async function resolveAppointmentServicePayload({
  barberId,
  serviceId = null,
  serviceName = "",
  startAt = null,
  endAt = null,
}) {
  const resolvedService = await resolveBarberServiceSelection({
    barberId,
    serviceId,
    serviceName,
  });

  const finalStartAt = startAt ? new Date(startAt) : null;
  let finalEndAt = endAt ? new Date(endAt) : null;

  if (!finalEndAt && finalStartAt) {
    const reservationMinutes =
      getReservationMinutesForResolvedService(resolvedService);
    finalEndAt = new Date(finalStartAt);
    finalEndAt.setMinutes(finalEndAt.getMinutes() + reservationMinutes);
  }

  return {
    ...resolvedService,
    startAt: finalStartAt,
    endAt: finalEndAt,
  };
}

function formatAppointmentDateTime(startAt) {
  const start = startAt ? new Date(startAt) : null;

  const date = start ? start.toLocaleDateString("he-IL", { timeZone: DEFAULT_TIME_ZONE }) : "-";

  const time = start
    ? start.toLocaleTimeString("he-IL", {
        timeZone: DEFAULT_TIME_ZONE,
        hourCycle: "h23",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "-";

  return { date, time };
}
async function getAppointmentBarberName(appointment) {
  const info = await getAppointmentBarberInfo(appointment);
  return info.name;
}

async function getAppointmentBarberInfo(appointment) {
  try {
    if (!appointment?.barberId) return { name: "-", phone: "" };

    if (
      typeof appointment.barberId === "object" &&
      appointment.barberId?.name
    ) {
      return {
        name: appointment.barberId.name || "-",
        phone: appointment.barberId.phone || "",
      };
    }

    const barber = await Barber.findById(appointment.barberId)
      .select("name phone")
      .lean();

    return { name: barber?.name || "-", phone: barber?.phone || "" };
  } catch (err) {
    console.error("getAppointmentBarberInfo error:", err.message);
    return { name: "-", phone: "" };
  }
}

function formatBarberLabelForCustomer({ name, phone }) {
  const cleanName = name || "-";
  const cleanPhone = String(phone || "").trim();
  return cleanPhone ? `${cleanName} · ${cleanPhone}` : cleanName;
}

function getAppointmentBarberId(appointment) {
  if (!appointment?.barberId) return null;

  if (typeof appointment.barberId === "object" && appointment.barberId?._id) {
    return appointment.barberId._id;
  }

  return appointment.barberId;
}
function getDateOnlyFromStartAt(startAt) {
  if (!startAt) return "";
  return dateToZonedDateString(startAt, DEFAULT_TIME_ZONE);
}
function isSameLocalDay(a, b) {
  return dateToZonedDateString(a, DEFAULT_TIME_ZONE) === dateToZonedDateString(b, DEFAULT_TIME_ZONE);
}

function getPushDateLabel(startAt) {
  const start = new Date(startAt);
  const now = new Date();

  if (Number.isNaN(start.getTime())) return "";

  if (isSameLocalDay(start, now)) {
    return "היום";
  }

  return start.toLocaleDateString("he-IL", {
    timeZone: DEFAULT_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}
function triggerWaitlistForAppointment(appointment) {
  const barberId =
    typeof appointment?.barberId === "object"
      ? appointment?.barberId?._id
      : appointment?.barberId;

  const date = getDateOnlyFromStartAt(appointment?.startAt);

  if (!barberId || !date) return;

  processWaitlistForBarberDate(barberId, date).catch((err) =>
    console.error("processWaitlistForBarberDate error:", err.message),
  );
}

function canClientManageAppointment(appointment) {
  if (!appointment) return false;
  if (!appointment.clientCanEdit) return false;
  if (appointment.status === "cancelled") return false;
  if (appointment.status === "done") return false;
  if (appointment.status === "no_show") return false;

  const cutoffMinutes = Number(appointment.clientEditCutoffMinutes || 180);
  const now = new Date();
  const diffMs = new Date(appointment.startAt).getTime() - now.getTime();
  const diffMinutes = diffMs / (1000 * 60);

  return diffMinutes >= cutoffMinutes;
}

function buildDayRange(date) {
  return buildZonedDayRange(date);
}
async function validateBarberScheduleOrFail(barberId, startAt, endAt, enforcePolicy = true) {
  const barber = await Barber.findById(barberId).lean();

  if (!barber) {

    return { ok: false, status: 404, message: "Barber not found" };
  }

  if (enforcePolicy) {
    const policy = validateBookingPolicy(barber, startAt);
    if (!policy.ok) return {ok:false,status:400,message:policy.message};
  }
  const scheduleCheck = validateAppointmentAgainstSchedule(
    barber,
    new Date(startAt),
    new Date(endAt),
  );

  if (!scheduleCheck.ok) {
    return { ok: false, status: 400, message: scheduleCheck.message };
  }

  return { ok: true, barber };
}

async function findOverlap({ barberId, startAt, endAt, excludeId = null }) {
  const query = buildBarberOverlapQuery({
    barberId,
    startAt,
    endAt,
    excludeId,
  });

  const overlap = await Appointment.findOne(query).lean();

  return overlap;
}

async function notifyAppointmentCreated(appointment) {
  try {
    const { date, time } = formatAppointmentDateTime(appointment.startAt);

    const customerPhone = normalizeIsraeliPhone(appointment.phone);
    const bookingCode = appointment.bookingCode || "-";
    const customerName = appointment.customerName || "לקוח";
    const service = appointment.service || "-";
    const barberInfo = await getAppointmentBarberInfo(appointment);
    const barberName = barberInfo.name;
    const customerBarberLabel = formatBarberLabelForCustomer(barberInfo);
    const barberId = getAppointmentBarberId(appointment);

    const adminMessage = `תור חדש נקבע ✅
לקוח: ${customerName}
טלפון: ${appointment.phone || "-"}
ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    const customerMessage = `היי ${customerName},
התור שלך נקבע בהצלחה ✅

ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    if (ADMIN_WHATSAPP_PHONE) {
      try {
        await sendWhatsAppToPhone(ADMIN_WHATSAPP_PHONE, adminMessage);
      } catch (err) {
        console.error("admin WhatsApp (created) failed:", err.message);
      }
    }

    const pushDateLabel = getPushDateLabel(appointment.startAt);

    await sendPushToRelevantAdmins({
      title: "תור חדש נקבע",
      body: `${customerName} • ${barberName} • ${service} • ${pushDateLabel} • ${time}`,
      barberId,
      includeMainAdmins: false,
      data: {
        type: "appointment_created",
        appointmentId: String(appointment._id),
        startAt: appointment.startAt,
        dateLabel: pushDateLabel,
        time,
      },
    });

    if (customerPhone) {
      // await sendWhatsAppToPhone(customerPhone, customerMessage);
      await sendAppointmentSuccessTemplate(customerPhone, {
        customerName,
        barberName: customerBarberLabel,
        service,
        date,
        time,
      });
    }
  } catch (err) {
    console.error("notifyAppointmentCreated error:", err.message);
  }
}

async function notifyAppointmentUpdated(appointment) {
  try {
    const { date, time } = formatAppointmentDateTime(appointment.startAt);

    const customerPhone = normalizeIsraeliPhone(appointment.phone);
    const bookingCode = appointment.bookingCode || "-";
    const customerName = appointment.customerName || "לקוח";
    const service = appointment.service || "-";
    const barberInfo = await getAppointmentBarberInfo(appointment);
    const barberName = barberInfo.name;
    const customerBarberLabel = formatBarberLabelForCustomer(barberInfo);
    const barberId = getAppointmentBarberId(appointment);

    const adminMessage = `תור עודכן ✏️
לקוח: ${customerName}
טלפון: ${appointment.phone || "-"}
ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}
סטטוס: ${appointment.status || "-"}`;

    const customerMessage = `היי ${customerName},
התור שלך עודכן ✏️

ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    // await sendWhatsAppToPhone(ADMIN_WHATSAPP_PHONE, adminMessage);

    const pushDateLabel = getPushDateLabel(appointment.startAt);

    await sendPushToRelevantAdmins({
      title: "תור עודכן",
      body: `${customerName} • ${barberName} • ${service} • ${pushDateLabel} • ${time}`,
      barberId,
      includeMainAdmins: false,
      data: {
        type: "appointment_updated",
        appointmentId: String(appointment._id),
        startAt: appointment.startAt,
        dateLabel: pushDateLabel,
        time,
      },
    });

    if (customerPhone) {
      // await sendWhatsAppToPhone(customerPhone, customerMessage);
      await sendAppointmentEditTemplate(customerPhone, {
        customerName,
        barberName: customerBarberLabel,
        service,
        date,
        time,
      });
    }
  } catch (err) {
    console.error("notifyAppointmentUpdated error:", err.message);
  }
}

async function notifyAppointmentCancelled(appointment) {
  try {
    const { date, time } = formatAppointmentDateTime(appointment.startAt);

    const customerPhone = normalizeIsraeliPhone(appointment.phone);
    const bookingCode = appointment.bookingCode || "-";
    const customerName = appointment.customerName || "לקוח";
    const service = appointment.service || "-";
    const barberInfo = await getAppointmentBarberInfo(appointment);
    const barberName = barberInfo.name;
    const customerBarberLabel = formatBarberLabelForCustomer(barberInfo);
    const barberId = getAppointmentBarberId(appointment);

    const adminMessage = `תור בוטל ❌
לקוח: ${customerName}
טלפון: ${appointment.phone || "-"}
ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    const customerMessage = `היי ${customerName},
התור שלך בוטל ❌

ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    // await sendWhatsAppToPhone(ADMIN_WHATSAPP_PHONE, adminMessage);

    const pushDateLabel = getPushDateLabel(appointment.startAt);

    await sendPushToRelevantAdmins({
      title: "תור התבטל",
      body: `${customerName} • ${barberName} • ${service} • ${pushDateLabel} • ${time}`,
      barberId,
      includeMainAdmins: false,
      data: {
        type: "appointment_cancelled",
        appointmentId: String(appointment._id),
        startAt: appointment.startAt,
        dateLabel: pushDateLabel,
        time,
      },
    });

    if (customerPhone) {
      // await sendWhatsAppToPhone(customerPhone, customerMessage);
      await sendAppointmentCancelTemplate(customerPhone, {
        customerName,
        barberName: customerBarberLabel,
        service,
        date,
        time,
      });
    }
  } catch (err) {
    console.error("notifyAppointmentCancelled error:", err.message);
  }
}

async function notifyAppointmentDeleted(appointment) {
  try {
    const { date, time } = formatAppointmentDateTime(appointment.startAt);

    const customerPhone = normalizeIsraeliPhone(appointment.phone);
    const bookingCode = appointment.bookingCode || "-";
    const customerName = appointment.customerName || "לקוח";
    const service = appointment.service || "-";
    const barberName = await getAppointmentBarberName(appointment);
    const barberId = getAppointmentBarberId(appointment);

    const adminMessage = `תור נמחק 🗑️
לקוח: ${customerName}
טלפון: ${appointment.phone || "-"}
ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    const customerMessage = `היי ${customerName},
התור שלך נמחק ממערכת ההזמנות 🗑️

ספר: ${barberName}
שירות: ${service}
תאריך: ${date}
שעה: ${time}
קוד הזמנה: ${bookingCode}`;

    // await sendWhatsAppToPhone(ADMIN_WHATSAPP_PHONE, adminMessage);

    const pushDateLabel = getPushDateLabel(appointment.startAt);

    await sendPushToRelevantAdmins({
      title: "תור נמחק",
      body: `${customerName} • ${barberName} • ${service} • ${pushDateLabel} • ${time}`,
      barberId,
      includeMainAdmins: false,
      data: {
        type: "appointment_deleted",
        appointmentId: String(appointment._id),
        startAt: appointment.startAt,
        dateLabel: pushDateLabel,
        time,
      },
    });
    if (customerPhone) {
      await sendWhatsAppToPhone(customerPhone, customerMessage);
    }
  } catch (err) {
    console.error("notifyAppointmentDeleted error:", err.message);
  }
}

// GET /api/appointments?date=YYYY-MM-DD&barberId=...&status=...
router.get("/", requireAuth, async (req, res) => {
  try {
    const q = {};
    const { barberId, date, status, from, to } = req.query;
    if (from || to) {
      const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
      if (!validDate(from) || !validDate(to) || from > to ||
          Date.parse(to) - Date.parse(from) > 62 * 86400000) {
        return res.status(400).json({ message: "Invalid appointment date range (maximum 62 days)" });
      }
      q.startAt = { $gte: buildDayRange(from).dayStart, $lte: buildDayRange(to).dayEnd };
    }

    if (barberId) q.barberId = barberId;
    if (status) q.status = status;

    if (date) {
      const { dayStart, dayEnd } = buildDayRange(date);
      q.startAt = { $gte: dayStart, $lte: dayEnd };
    }

    if (isAdmin(req)) {
      const isMainAdmin = await getMainAdminStatusForUser(req.user);
      if (!isMainAdmin) {
        const ownBarberId = await getAuthorizedBarberId(req);
        if (!ownBarberId) return res.json({ appointments: [] });
        q.barberId = ownBarberId;
      }
    } else {
      if (!req.user?._id) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      q.createdByUserId = req.user._id;
    }

    const list = await Appointment.find(q)
      .select("barberId startAt endAt status notes customerName phone normalizedPhone serviceId service servicePrice serviceDurationMin bookingCode manageToken missedReport")
      .sort({ startAt: 1 })
      .populate("barberId", "name")
      .lean();

    // Only admins see customer block state (used by report / release actions).
    const blockedByPhone = new Map();
    if (isAdmin(req) && list.length) {
      const phones = [...new Set(list.map((a) => a.normalizedPhone || normalizeCustomerPhone(a.phone)).filter(Boolean))];
      if (phones.length) {
        const blocked = await Customer.find({ normalizedPhone: { $in: phones }, isBlocked: true })
          .select("normalizedPhone isBlocked blockType blockReason paymentBlock")
          .lean();
        for (const c of blocked) blockedByPhone.set(c.normalizedPhone, c);
      }
    }

    const appointments = list.map((a) => {
      const barberObj =
        a.barberId && typeof a.barberId === "object" ? a.barberId : null;

      return {
        _id: String(a._id),
        barberId: barberObj?._id ? String(barberObj._id) : "",
        barber: barberObj
          ? {
              _id: barberObj._id ? String(barberObj._id) : "",
              name: barberObj.name || "",
            }
          : null,
        date: a.startAt ? dateToZonedDateString(a.startAt, DEFAULT_TIME_ZONE) : null,
        time: a.startAt
          ? formatAppointmentDateTime(a.startAt).time
          : null,
        startAt: a.startAt,
        endAt: a.endAt,
        status: a.status,
        notes: a.notes || "",
        customer: {
          name: a.customerName || "",
          phone: a.phone || "",
        },
        service: {
          _id: a.serviceId ? String(a.serviceId) : "",
          name: a.service || "",
          price: Number(a.servicePrice || 0),
          durationMin: Number(a.serviceDurationMin || 0),
        },
        bookingCode: a.bookingCode || null,
        manageToken: a.manageToken || null,
        missedReport: a.missedReport || "",
        customerBlock: (() => {
          const c = blockedByPhone.get(a.normalizedPhone || normalizeCustomerPhone(a.phone));
          if (!c) return null;
          return {
            isBlocked: true,
            blockType: c.blockType || "manual",
            blockReason: c.blockReason || "",
            paymentBlock: serializePaymentBlock(c),
          };
        })(),
      };
    });

    return res.json({ appointments });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

// POST /api/appointments
router.post("/", optionalAuth, async (req, res) => {
  try {
    const admin = isAdmin(req);
    const {
      barberId,
      startAt,
      endAt,
      customerName,
      phone,
      service,
      notes,
      customerId,
      serviceId,
      date,
      time,
    } = req.body;
    // The public booking screens submit date/time, while the management forms
    // submit explicit startAt/endAt values. A logged-in admin may still use the
    // public screen in the same browser, so authentication alone must not bypass
    // a customer's phone block.
    const publicBookingRequest = Boolean(date && time && !startAt);

    let finalBarberId = barberId;
    let finalStartAt = startAt;
    let finalEndAt = endAt;
    let finalCustomerName = customerName ? String(customerName).trim() : "";
    let finalPhone = phone ? String(phone).trim() : "";
    let finalService = service ? String(service).trim() : "";
    let finalServiceId = serviceId ? String(serviceId).trim() : "";
    let finalServiceDurationMin = 0;
    let finalServicePrice = 0;
    let finalServiceKey = "";
    let finalNormalizedPhone = "";

    if (!finalStartAt && date && time && finalBarberId) {
      finalStartAt = zonedDateTimeToUtc(date, String(time).slice(0, 8));
    }

    if (!finalCustomerName && customerId) {
      finalCustomerName = "לקוח";
    }

    if (!finalBarberId) {
      return res.status(400).json({ message: "Barber is required" });
    }

    if (admin && !(await canAdminAccessBarber(req, finalBarberId))) {
      return res
        .status(403)
        .json({ message: "You can only manage your own appointments" });
    }

    if (!finalStartAt) {
      return res.status(400).json({ message: "Missing fields" });
    }

    if (!finalCustomerName) {
      return res.status(400).json({ message: "customerName is required" });
    }

    if (!finalPhone) {
      return res.status(400).json({ message: "phone is required" });
    }

    finalNormalizedPhone = normalizeCustomerPhone(finalPhone);
    finalPhone = toLocalCustomerPhone(finalPhone);

    // Independent reads only; locked conflict/insert checks remain ordered.
    const prepareStart = performance.now();
    const [serviceResult, customerResult] = await Promise.allSettled([
      resolveAppointmentServicePayload({
        barberId: finalBarberId,
        serviceId: finalServiceId || null,
        serviceName: finalService,
        startAt: finalStartAt,
        endAt: admin ? finalEndAt : null,
      }),
      (async () => {
        if (!admin || publicBookingRequest) {
          const blockedCustomer = await Customer.findOne({
            normalizedPhone: finalNormalizedPhone,
            isBlocked: true,
          })
            .select("blockReason blockType paymentBlock isBlocked")
            .lean();
          if (blockedCustomer) {
            const error = createHttpError(403, buildBlockedMessage(blockedCustomer));
            error.paymentBlock = serializePaymentBlock(blockedCustomer);
            throw error;
          }
        }
      })(),
    ]);
    recordStage("booking_prepare", performance.now() - prepareStart);
    // Preserve the former customer-denial precedence if both reads fail.
    if (customerResult.status === "rejected") throw customerResult.reason;
    if (serviceResult.status === "rejected") throw serviceResult.reason;
    const resolvedService = serviceResult.value;

    finalServiceId = resolvedService.serviceId;
    finalService = resolvedService.serviceName;
    finalServiceDurationMin = Number(resolvedService.durationMin || 0);
    finalServicePrice = Number(resolvedService.price || 0);
    finalServiceKey = resolvedService.serviceKey || "";

    const s = new Date(resolvedService.startAt);
    const e = new Date(resolvedService.endAt);

    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
      return res.status(400).json({ message: "Invalid date format" });
    }

    if (!(s < e)) {
      return res.status(400).json({ message: "Invalid time range" });
    }

    const appointment = await withBarberLocks([finalBarberId], async () => {
      const scheduleCheck = await validateBarberScheduleOrFail(
        finalBarberId,
        s,
        e,
        !admin,
      );

      if (!scheduleCheck.ok) {
        throw createHttpError(scheduleCheck.status, scheduleCheck.message);
      }

      // Every writer, including barbers/admins, must respect occupied intervals.
      const overlap = await findOverlap({ barberId: finalBarberId, startAt: s, endAt: e });
      if (overlap) {
        throw createHttpError(409, "השעה הזו כבר נתפסה. בחר שעה אחרת.");
      }

      if (!admin) {
        const existingActiveAppointmentQuery = buildCustomerFutureAppointmentQuery({
          customerId,
          phone: finalPhone,
          normalizedPhone: finalNormalizedPhone,
          now: new Date(),
          statuses: BLOCKING_CUSTOMER_STATUSES,
        });

        if (!existingActiveAppointmentQuery.$or.length) {
          throw createHttpError(400, "Missing customer identity");
        }

        const existingActiveAppointment = await Appointment.findOne(
          existingActiveAppointmentQuery,
        ).lean();

        if (existingActiveAppointment) {
          throw createHttpError(
            400,
            "כבר קיים תור פעיל. אי אפשר לקבוע תור נוסף לפני סיום או ביטול התור הקיים.",
          );
        }
      }

      return Appointment.create({
        barberId: finalBarberId,
        startAt: s,
        endAt: e,
        customerName: finalCustomerName,
        phone: finalPhone,
        normalizedPhone: finalNormalizedPhone,
        serviceId: finalServiceId,
        serviceKey: finalServiceKey,
        service: finalService,
        serviceDurationMin: finalServiceDurationMin,
        servicePrice: finalServicePrice,
        notes: notes ? String(notes).trim() : "",
        status: "booked",
        manageToken: generateManageToken(),
        bookingCode: generateBookingCode(),
        clientCanEdit: true,
        clientEditCutoffMinutes: 180,
        createdByUserId: req.user?._id || customerId || null,
      });
    });

    await upsertCustomer({
      name: finalCustomerName,
      phone: finalPhone,
      trusted: isAdmin(req),
      source: isAdmin(req) ? "admin" : "appointment",
      verifiedAt: isAdmin(req) ? new Date() : null,
    });

    notifyAppointmentCreated(appointment).catch((err) =>
      console.error("notifyAppointmentCreated error:", err.message),
    );

    return res.status(201).json({
      appointmentId: appointment._id,
      bookingCode: appointment.bookingCode,
      manageToken: appointment.manageToken,
      startAt: appointment.startAt,
      endAt: appointment.endAt,
      message: "Appointment booked successfully",
    });
  } catch (e) {
    console.error("CREATE APPOINTMENT ERROR:", e);
    res.status(e.status || 500).json({
      message: e.message,
      ...(e.paymentBlock ? { blocked: true, paymentBlock: e.paymentBlock } : {}),
    });
  }
});

// GET /api/appointments/public/latest?phone=05...
router.get("/public/latest", async (req, res) => {
  try {
    const normalizedPhone = normalizeCustomerPhone(req.query.phone);
    if (!normalizedPhone) {
      return res.json({ trusted: false, appointment: null });
    }

    const customer = await Customer.findOne({
      normalizedPhone,
      trusted: true,
    }).lean();

    if (!customer) {
      return res.json({ trusted: false, appointment: null });
    }

    const activeStatuses = ["booked", "checked_in", "in_service"];
    const now = new Date();

    const appointment = await Appointment.findOne({
      normalizedPhone,
      status: { $in: activeStatuses },
      endAt: { $gt: now },
    })
      .sort({ startAt: 1 })
      .populate("barberId", "name");

    return res.json({
      trusted: true,
      customer: {
        _id: String(customer._id),
        name: customer.name || "",
        phone: customer.phone || "",
        normalizedPhone: customer.normalizedPhone || "",
      },
      appointment: appointment ? serializePublicAppointment(appointment) : null,
    });
  } catch (err) {
    console.error("GET LATEST PUBLIC APPOINTMENT ERROR:", err);
    return res.status(500).json({ message: "Failed to load appointment" });
  }
});

// GET /api/appointments/public/:token
router.get("/public/:token", async (req, res) => {
  try {
    const appointment = await Appointment.findOne({
      manageToken: req.params.token,
    }).populate("barberId", "name");

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }

    return res.json(serializePublicAppointment(appointment));
  } catch (err) {
    console.error("GET PUBLIC APPOINTMENT ERROR:", err);
    res.status(500).json({ message: "Failed to load appointment" });
  }
});

// DELETE /api/appointments/public/:token
router.delete("/public/:token", async (req, res) => {
  try {
    const appointment = await Appointment.findOne({
      manageToken: req.params.token,
    });

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }

    if (!canClientManageAppointment(appointment)) {
      return res.status(403).json({
        message: "You can only cancel at least 2 hours before the appointment",
      });
    }

    appointment.status = "cancelled";
    appointment.cancelledAt = new Date();
    appointment.cancelledByUserId = null;

    await appointment.save();

    notifyAppointmentCancelled(appointment).catch((err) =>
      console.error("notifyAppointmentCancelled error:", err.message),
    );

    triggerWaitlistForAppointment(appointment);

    return res.json({ message: "Appointment cancelled successfully" });
  } catch (err) {
    console.error("DELETE PUBLIC APPOINTMENT ERROR:", err);
    res.status(500).json({ message: "Failed to cancel appointment" });
  }
});

// PATCH /api/appointments/public/:token
router.patch("/public/:token", async (req, res) => {
  try {
    const appointment = await Appointment.findOne({
      manageToken: req.params.token,
    });

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }

    if (!canClientManageAppointment(appointment)) {
      return res.status(403).json({
        message: "You can only change at least 2 hours before the appointment",
      });
    }

    const oldBarberId = appointment.barberId;
    const oldStartAt = appointment.startAt;

    const {
      barberId,
      startAt,
      endAt,
      service,
      serviceId,
      notes,
      customerName,
      phone,
    } =
      req.body;

    const nextBarberId = barberId ?? appointment.barberId;
    const nextStartAt = startAt
      ? new Date(startAt)
      : new Date(appointment.startAt);
    let nextEndAt = endAt ? new Date(endAt) : new Date(appointment.endAt);

    const resolvedService = await resolveAppointmentServicePayload({
      barberId: nextBarberId,
      serviceId: serviceId ?? appointment.serviceId ?? null,
      serviceName: service ?? appointment.service ?? "",
      startAt: nextStartAt,
      endAt: null,
    });

    nextEndAt = new Date(resolvedService.endAt);

    if (
      Number.isNaN(nextStartAt.getTime()) ||
      Number.isNaN(nextEndAt.getTime())
    ) {
      return res.status(400).json({ message: "Invalid date format" });
    }

    if (!(nextStartAt < nextEndAt)) {
      return res.status(400).json({ message: "Invalid time range" });
    }

    await withBarberLocks([oldBarberId, nextBarberId], async () => {
      const scheduleCheck = await validateBarberScheduleOrFail(
        nextBarberId,
        nextStartAt,
        nextEndAt,
      );
      if (!scheduleCheck.ok) {
        throw createHttpError(scheduleCheck.status, scheduleCheck.message);
      }

      const overlap = await findOverlap({
        barberId: nextBarberId,
        startAt: nextStartAt,
        endAt: nextEndAt,
        excludeId: appointment._id,
      });

      if (overlap) {
        throw createHttpError(409, "השעה הזו כבר נתפסה. בחר שעה אחרת.");
      }

      appointment.barberId = nextBarberId;
      appointment.startAt = nextStartAt;
      appointment.endAt = nextEndAt;
      appointment.serviceId = resolvedService.serviceId;
      appointment.serviceKey = resolvedService.serviceKey || "";
      appointment.service = resolvedService.serviceName;
      appointment.serviceDurationMin = Number(resolvedService.durationMin || 0);
      appointment.servicePrice = Number(resolvedService.price || 0);
      appointment.notes = notes ?? appointment.notes;
      appointment.customerName = customerName ?? appointment.customerName;
      appointment.phone = phone ?? appointment.phone;
      appointment.normalizedPhone = normalizeCustomerPhone(appointment.phone);

      await appointment.save();
    });

    if (appointment.phone) {
      await upsertCustomer({
        name: appointment.customerName,
        phone: appointment.phone,
        trusted: false,
        source: "appointment",
      });
    }

    notifyAppointmentUpdated(appointment).catch((err) =>
      console.error("notifyAppointmentUpdated error:", err.message),
    );

    processWaitlistForBarberDate(
      typeof oldBarberId === "object" ? oldBarberId._id : oldBarberId,
      dateToZonedDateString(oldStartAt, DEFAULT_TIME_ZONE),
    ).catch((err) =>
      console.error("processWaitlistForBarberDate error:", err.message),
    );

    return res.json({
      message: "Appointment updated successfully",
      appointmentId: appointment._id,
      bookingCode: appointment.bookingCode,
      manageToken: appointment.manageToken,
      manageUrl: `${process.env.CLIENT_URL}/manage-appointment?token=${appointment.manageToken}`,
    });
  } catch (err) {
    console.error("PATCH PUBLIC APPOINTMENT ERROR:", err);
    res
      .status(err.status || 500)
      .json({ message: err.message || "Failed to update appointment" });
  }
});

// PATCH /api/appointments/:id
router.patch("/:id", requireAuth, async (req, res) => {
  try {
    const appt = await Appointment.findById(req.params.id);
    if (!appt) return res.status(404).json({ message: "Not found" });

    const admin = isAdmin(req);

    if (!admin) {
      if (String(appt.createdByUserId) !== String(req.user?._id)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const cutoffMin = appt.clientEditCutoffMinutes ?? 180;
      const cutoffTime = new Date(
        new Date(appt.startAt).getTime() - cutoffMin * 60000,
      );

      if (new Date() >= cutoffTime) {
        return res.status(403).json({ message: "Too late (2 hour cutoff)" });
      }
    } else if (!(await canAdminAccessBarber(req, appt.barberId))) {
      return res
        .status(403)
        .json({ message: "You can only manage your own appointments" });
    }

    const oldBarberId = appt.barberId;
    const oldStartAt = appt.startAt;
    const oldDurationMs = new Date(appt.endAt) - new Date(appt.startAt);
    const oldServiceId = appt.serviceId;
    const oldServiceName = appt.service;

    const allowed = [
      "barberId",
      "customerName",
      "phone",
      "service",
      "serviceId",
      "notes",
      "status",
      "startAt",
      "endAt",
      "clientCanEdit",
      "clientEditCutoffMinutes",
    ];

    for (const k of Object.keys(req.body)) {
      if (!allowed.includes(k)) continue;
      appt[k] = req.body[k];
    }

    if (admin && !(await canAdminAccessBarber(req, appt.barberId))) {
      return res
        .status(403)
        .json({ message: "You can only move appointments inside your barber" });
    }

    appt.normalizedPhone = normalizeCustomerPhone(appt.phone);

    appt.startAt = new Date(appt.startAt);
    appt.endAt = new Date(appt.endAt);

    if (appt.status !== "cancelled") {
      const selectionChanged = String(appt.barberId) !== String(oldBarberId) ||
        String(appt.serviceId) !== String(oldServiceId) || appt.service !== oldServiceName;
      const timeChanged = appt.startAt.getTime() !== new Date(oldStartAt).getTime();
      let requestedEndAt = null;
      if (admin && req.body.endAt) requestedEndAt = appt.endAt;
      else if (!selectionChanged && (admin || !timeChanged)) {
        // Metadata edits and barber moves preserve an existing manual duration.
        requestedEndAt = new Date(appt.startAt.getTime() + oldDurationMs);
      }
      const resolvedService = await resolveAppointmentServicePayload({
        barberId: appt.barberId,
        serviceId: appt.serviceId,
        serviceName: appt.service,
        startAt: appt.startAt,
        endAt: requestedEndAt,
      });

      appt.serviceId = resolvedService.serviceId;
      appt.serviceKey = resolvedService.serviceKey || "";
      appt.service = resolvedService.serviceName;
      appt.serviceDurationMin = Number(resolvedService.durationMin || 0);
      appt.servicePrice = Number(resolvedService.price || 0);
      appt.endAt = new Date(resolvedService.endAt);
    }

    if (
      Number.isNaN(appt.startAt.getTime()) ||
      Number.isNaN(appt.endAt.getTime())
    ) {
      return res.status(400).json({ message: "Invalid date format" });
    }

    if (!(appt.startAt < appt.endAt)) {
      return res.status(400).json({ message: "Invalid time range" });
    }

    await withBarberLocks([oldBarberId, appt.barberId], async () => {
      if (appt.status !== "cancelled") {
        // Customer moves must obey hours and breaks. An authenticated admin/barber
        // may intentionally override the schedule from the timeline after seeing
        // the warning in the management UI.
        if (!admin) {
        const scheduleCheck = await validateBarberScheduleOrFail(
          appt.barberId,
          appt.startAt,
          appt.endAt,
        );
        if (!scheduleCheck.ok) {
          throw createHttpError(scheduleCheck.status, scheduleCheck.message);
        }
        }
        {
          // Schedule overrides never permit overlapping another appointment.
          const overlap = await findOverlap({
            barberId: appt.barberId,
            startAt: appt.startAt,
            endAt: appt.endAt,
            excludeId: appt._id,
          });

          if (overlap) {
            throw createHttpError(409, "Time already booked");
          }
        }
      }

      await appt.save();
    });

    if (admin && appt.phone) {
      await upsertCustomer({
        name: appt.customerName,
        phone: appt.phone,
        trusted: true,
        source: "admin",
        verifiedAt: new Date(),
      });
    }

    notifyAppointmentUpdated(appt).catch((err) =>
      console.error("notifyAppointmentUpdated error:", err.message),
    );

    processWaitlistForBarberDate(
      typeof oldBarberId === "object" ? oldBarberId._id : oldBarberId,
      dateToZonedDateString(oldStartAt, DEFAULT_TIME_ZONE),
    ).catch((err) =>
      console.error("processWaitlistForBarberDate error:", err.message),
    );

    res.json(appt);
  } catch (e) {
    res.status(e.status || 500).json({ message: e.message });
  }
});

// DELETE /api/appointments/:id
router.delete("/:id", requireAuth, async (req, res) => {
  try {
    const appt = await Appointment.findById(req.params.id);
    if (!appt) return res.status(404).json({ message: "Not found" });

    const admin = isAdmin(req);

    if (!admin) {
      if (String(appt.createdByUserId) !== String(req.user?._id)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const cutoffMin = appt.clientEditCutoffMinutes ?? 180;
      const cutoffTime = new Date(
        new Date(appt.startAt).getTime() - cutoffMin * 60000,
      );

      if (new Date() >= cutoffTime) {
        return res.status(403).json({ message: "Too late (2 hour cutoff)" });
      }
    } else if (!(await canAdminAccessBarber(req, appt.barberId))) {
      return res
        .status(403)
        .json({ message: "You can only manage your own appointments" });
    }

    appt.status = "cancelled";
    appt.cancelledAt = new Date();
    appt.cancelledByUserId = req.user?._id || null;

    await appt.save();

    notifyAppointmentCancelled(appt).catch((err) =>
      console.error("notifyAppointmentCancelled error:", err.message),
    );

    triggerWaitlistForAppointment(appt);

    res.json({ cancelled: true });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

// DELETE /api/appointments/:id/hard
router.delete("/:id/hard", requireAuth, async (req, res) => {
  try {
    if (!isAdmin(req)) {
      return res.status(403).json({ message: "Admin only" });
    }

    const existing = await Appointment.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ message: "Not found" });
    }

    if (!(await canAdminAccessBarber(req, existing.barberId))) {
      return res
        .status(403)
        .json({ message: "You can only manage your own appointments" });
    }

    await Appointment.findByIdAndDelete(req.params.id);

    notifyAppointmentDeleted(existing).catch((err) =>
      console.error("notifyAppointmentDeleted error:", err.message),
    );

    triggerWaitlistForAppointment(existing);

    res.json({ deleted: true });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

async function loadAdminAppointment(req, res) {
  if (!isAdmin(req)) {
    res.status(403).json({ message: "Admin only" });
    return null;
  }
  const appt = await Appointment.findById(req.params.id);
  if (!appt) {
    res.status(404).json({ message: "Not found" });
    return null;
  }
  if (!(await canAdminAccessBarber(req, appt.barberId))) {
    res.status(403).json({ message: "You can only manage your own appointments" });
    return null;
  }
  return appt;
}

// POST /api/appointments/:id/report-missed  { kind: "late" | "no_show", amount? }
// Blocks the customer until they pay the barber (Bit) for this appointment.
router.post("/:id/report-missed", requireAuth, async (req, res) => {
  try {
    const appt = await loadAdminAppointment(req, res);
    if (!appt) return;

    const kind = req.body?.kind === "late" ? "late" : "no_show";
    const customer = await applyPaymentBlock({
      appointment: appt,
      kind,
      amount: req.body?.amount,
      userId: req.user?._id,
    });

    appt.missedReport = kind;
    if (kind === "no_show" && appt.status !== "cancelled") appt.status = "no_show";
    await appt.save();

    return res.json({
      ok: true,
      appointmentId: String(appt._id),
      status: appt.status,
      missedReport: appt.missedReport,
      customerBlock: {
        isBlocked: true,
        blockType: "payment",
        blockReason: customer?.blockReason || "",
        paymentBlock: serializePaymentBlock(customer),
      },
    });
  } catch (e) {
    console.error("REPORT MISSED APPOINTMENT ERROR:", e);
    res.status(e.status || 500).json({ message: e.message });
  }
});

// POST /api/appointments/:id/release-block — barber confirms payment, unblock.
router.post("/:id/release-block", requireAuth, async (req, res) => {
  try {
    const appt = await loadAdminAppointment(req, res);
    if (!appt) return;

    const normalizedPhone = appt.normalizedPhone || normalizeCustomerPhone(appt.phone);
    if (!normalizedPhone) {
      return res.status(400).json({ message: "לתור אין מספר טלפון תקין" });
    }

    await Customer.updateOne({ normalizedPhone }, buildUnblockUpdate());
    return res.json({ ok: true, appointmentId: String(appt._id), customerBlock: null });
  } catch (e) {
    console.error("RELEASE CUSTOMER BLOCK ERROR:", e);
    res.status(e.status || 500).json({ message: e.message });
  }
});

router._private = {
  notifyAppointmentCreated,
  notifyAppointmentUpdated,
  notifyAppointmentCancelled,
  notifyAppointmentDeleted,
  withBarberLocks,
  findOverlap,
  formatAppointmentDateTime,
  getReservationMinutesForResolvedService,
};

module.exports = router;
