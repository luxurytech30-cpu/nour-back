const Barber = require("../models/Barber");
const Customer = require("../models/Customer");
const { upsertCustomer, toLocalCustomerPhone } = require("./customerStore");
const { DEFAULT_TIME_ZONE, dateToZonedDateString } = require("./timeZone");

const PAYMENT_BLOCK_KINDS = ["late", "no_show"];

function formatAmount(amount) {
  const value = Number(amount || 0);
  if (!Number.isFinite(value) || value <= 0) return "";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatDateLabel(date) {
  if (!date) return "";
  const key = dateToZonedDateString(new Date(date), DEFAULT_TIME_ZONE);
  const [y, m, d] = String(key || "").split("-");
  return y && m && d ? `${d}/${m}/${y}` : "";
}

function serializePaymentBlock(customer) {
  const pb = customer?.paymentBlock;
  if (!customer?.isBlocked || customer?.blockType !== "payment" || !pb) {
    return null;
  }
  return {
    kind: pb.kind || "no_show",
    amount: Number(pb.amount || 0),
    barberId: pb.barberId ? String(pb.barberId) : "",
    barberName: pb.barberName || "",
    barberPhone: pb.barberPhone || "",
    appointmentId: pb.appointmentId ? String(pb.appointmentId) : "",
    appointmentStartAt: pb.appointmentStartAt || null,
    serviceName: pb.serviceName || "",
  };
}

/** Hebrew message shown to a blocked customer when booking is refused. */
function buildBlockedMessage(customer, action = "book") {
  const payment = serializePaymentBlock(customer);
  if (payment) {
    const what = payment.kind === "late" ? "איחרת" : "לא הגעת";
    const when = formatDateLabel(payment.appointmentStartAt);
    const amount = formatAmount(payment.amount);
    let payLine = "כדי לקבוע תור חדש עליך לשלם על התור הקודם בביט";
    if (payment.barberPhone) payLine += ` למספר ${payment.barberPhone}`;
    if (payment.barberName) payLine += ` (${payment.barberName})`;
    if (amount) payLine += `, סכום: ₪${amount}`;
    return `${what} לתור הקודם${when ? ` (${when})` : ""}. ${payLine}. לאחר התשלום הספר ישחרר את החסימה ותוכל לקבוע תור.`;
  }

  const prefix =
    action === "waitlist"
      ? "לא ניתן להצטרף לרשימת ההמתנה."
      : "לא ניתן לקבוע תור חדש.";
  return customer?.blockReason
    ? `${prefix} סיבה: ${customer.blockReason}`
    : `${prefix} יש ליצור קשר עם העסק.`;
}

/**
 * Payment-block a customer for a late / no-show appointment.
 * `appointment` must have barberId, startAt, phone/normalizedPhone, customerName.
 */
async function applyPaymentBlock({ appointment, kind, amount, userId }) {
  if (!PAYMENT_BLOCK_KINDS.includes(kind)) {
    const error = new Error("Invalid report type");
    error.status = 400;
    throw error;
  }

  const barber = await Barber.findById(appointment.barberId)
    .select("name phone")
    .lean();

  const finalAmount =
    amount != null && amount !== "" && Number.isFinite(Number(amount))
      ? Math.max(0, Number(amount))
      : Number(appointment.servicePrice || 0);

  const phone = appointment.phone || appointment.normalizedPhone;
  let customer = await upsertCustomer({
    name: appointment.customerName || "",
    phone,
    source: "appointment",
    preserveExistingName: true,
  });
  if (!customer) {
    const error = new Error("לתור אין מספר טלפון תקין");
    error.status = 400;
    throw error;
  }

  const kindLabel = kind === "late" ? "איחור" : "אי הגעה";
  customer = await Customer.findByIdAndUpdate(
    customer._id,
    {
      $set: {
        isBlocked: true,
        blockType: "payment",
        blockReason: `${kindLabel} לתור ${formatDateLabel(appointment.startAt)} - ממתין לתשלום בביט`,
        blockedAt: new Date(),
        blockedByUserId: userId || null,
        paymentBlock: {
          kind,
          amount: finalAmount,
          appointmentId: appointment._id || null,
          appointmentStartAt: appointment.startAt || null,
          barberId: barber?._id || appointment.barberId || null,
          barberName: barber?.name || "",
          barberPhone: barber?.phone ? toLocalCustomerPhone(barber.phone) || barber.phone : "",
          serviceName: appointment.service || "",
        },
      },
    },
    { returnDocument: "after" },
  ).lean();

  return customer;
}

function buildUnblockUpdate() {
  return {
    $set: {
      isBlocked: false,
      blockType: "manual",
      blockReason: "",
      blockedAt: null,
      blockedByUserId: null,
      paymentBlock: null,
    },
  };
}

module.exports = {
  PAYMENT_BLOCK_KINDS,
  applyPaymentBlock,
  buildBlockedMessage,
  buildUnblockUpdate,
  serializePaymentBlock,
};
