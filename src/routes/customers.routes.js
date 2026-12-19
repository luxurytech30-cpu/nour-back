const router = require("express").Router();
const { setTimeout: wait } = require("node:timers/promises");
const Customer = require("../models/Customer");
const { requireAuth } = require("../middleware/auth");
const { requireAdmin } = require("../middleware/admin");
const {
  cleanCustomerName,
  normalizeCustomerPhone,
  toLocalCustomerPhone,
  upsertCustomer,
} = require("../utils/customerStore");
const { sendBroadcastTemplate } = require("../utils/sendMessageWa");
const Appointment = require("../models/Appointment");
const { getMainAdminStatusForUser, getAuthorizedBarberId } = require("../middleware/admin");
const {
  applyPaymentBlock,
  buildBlockedMessage,
  buildUnblockUpdate,
  serializePaymentBlock,
} = require("../utils/customerBlock");

/**
 * Payment-block from the customers page: charge for the customer's most recent
 * past appointment (that this admin may manage).
 */
async function paymentBlockCustomer(req, customer) {
  const isMainAdmin = await getMainAdminStatusForUser(req.user);
  const ownBarberId = isMainAdmin ? null : await getAuthorizedBarberId(req);
  if (!isMainAdmin && !ownBarberId) {
    const error = new Error("אין לך הרשאה לחסום לקוח לתשלום");
    error.status = 403;
    throw error;
  }

  const query = {
    normalizedPhone: customer.normalizedPhone,
    startAt: { $lte: new Date() },
    status: { $ne: "cancelled" },
  };
  if (ownBarberId) query.barberId = ownBarberId;

  let appointment = await Appointment.findOne(query).sort({ startAt: -1 });
  const kind = req.body?.kind === "late" ? "late" : "no_show";

  if (!appointment) {
    // No past appointment: block on behalf of the admin's own barber.
    if (!ownBarberId) {
      const error = new Error("לא נמצא תור קודם ללקוח. יש לדווח מתוך התור עצמו.");
      error.status = 400;
      throw error;
    }
    appointment = {
      _id: null,
      barberId: ownBarberId,
      startAt: null,
      customerName: customer.name,
      phone: customer.phone || customer.normalizedPhone,
      servicePrice: 0,
      service: "",
    };
  }

  const blocked = await applyPaymentBlock({
    appointment,
    kind,
    amount: req.body?.amount,
    userId: req.user?._id,
  });

  if (appointment._id && appointment.save) {
    appointment.missedReport = kind;
    if (kind === "no_show") appointment.status = "no_show";
    await appointment.save();
  }
  return blocked;
}

const BROADCAST_BATCH_SIZE = 200;
const BROADCAST_CONCURRENCY = 10;

async function sendBroadcastRecipient(customer, message) {
  const phone = customer.normalizedPhone || customer.phone;
  try {
    await sendBroadcastTemplate(phone, { message });
  } catch (error) {
    const rateLimited = [4, 80008, 130429].includes(error.metaCode)
      || (error.httpStatus === 429 && error.metaCode == null);
    if (!rateLimited) throw error;

    const retryAfter = error.retryAfter;
    const retryDelay = retryAfter == null || /^\d+$/.test(retryAfter)
      ? Number(retryAfter || 0) * 1000
      : Date.parse(retryAfter) - Date.now();
    if (!Number.isFinite(retryDelay) || retryDelay > 10000) throw error;

    await wait(Math.max(2000, retryDelay));
    await sendBroadcastTemplate(phone, { message });
  }
}

const BROADCAST_TEST_RECIPIENTS = [
  { _id: "test-0543596761", name: "בדיקה 1", phone: "0543596761" },
  { _id: "test-0532374976", name: "בדיקה 2", phone: "0532374976" },
  { _id: "test-0548077675", name: "בדיקה 3", phone: "0548077675" },
];

function serializeCustomer(customer) {
  return {
    _id: String(customer._id),
    name: customer.name || "",
    normalizedName: customer.normalizedName || "",
    phone: toLocalCustomerPhone(customer.phone || customer.normalizedPhone),
    normalizedPhone: customer.normalizedPhone || "",
    trusted: Boolean(customer.trusted),
    source: customer.source || "",
    isBlocked: Boolean(customer.isBlocked),
    blockReason: customer.blockReason || "",
    blockedAt: customer.blockedAt || null,
    blockType: customer.isBlocked ? customer.blockType || "manual" : "",
    paymentBlock: serializePaymentBlock(customer),
  };
}

router.get("/authorization", async (req, res) => {
  try {
    const normalizedPhone = normalizeCustomerPhone(req.query.phone);
    if (!normalizedPhone) {
      return res.json({ trusted: false, customer: null });
    }

    const customer = await Customer.findOne({ normalizedPhone }).lean();
    return res.json({
      trusted: Boolean(customer?.trusted) && !customer?.isBlocked,
      blocked: Boolean(customer?.isBlocked),
      blockReason: customer?.blockReason || "",
      blockMessage: customer?.isBlocked ? buildBlockedMessage(customer) : "",
      paymentBlock: serializePaymentBlock(customer),
      customer: customer ? serializeCustomer(customer) : null,
    });
  } catch (error) {
    console.error("CUSTOMER AUTHORIZATION ERROR:", error);
    return res.status(500).json({ message: error.message });
  }
});

router.get("/count", requireAuth, requireAdmin, async (_req, res) => {
  try {
    return res.json({ count: await Customer.countDocuments({}).hint("_id_") });
  } catch (_error) {
    return res.status(500).json({ message: "Failed to count customers" });
  }
});

router.get("/", requireAuth, requireAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    const requestedLimit = Number(req.query.limit || 500);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.floor(requestedLimit), 1000)) : 500;
    const filter = {};
    if (req.query.blocked === "true") filter.isBlocked = true;
    if (req.query.blocked === "false") filter.isBlocked = { $ne: true };

    if (q) {
      const normalized = normalizeCustomerPhone(q);
      filter.$or = [
        { name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
        { phone: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") } },
      ];

      if (normalized) {
        filter.$or.push({ normalizedPhone: { $regex: normalized } });
      }
    }

    const customers = await Customer.find(filter)
      .select("name normalizedName phone normalizedPhone trusted source isBlocked blockReason blockedAt blockType paymentBlock")
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean();

    return res.json({ customers: customers.map(serializeCustomer) });
  } catch (error) {
    console.error("LIST CUSTOMERS ERROR:", error);
    return res.status(500).json({ message: error.message });
  }
});

router.patch("/:id/block", requireAuth, requireAdmin, async (req, res) => {
  try {
    const blocked = req.body?.blocked !== false;
    const reason = String(req.body?.reason || "").trim();

    if (blocked && req.body?.type === "payment") {
      const existing = await Customer.findById(req.params.id).lean();
      if (!existing) return res.status(404).json({ message: "Customer not found" });
      const customer = await paymentBlockCustomer(req, existing);
      return res.json({ customer: serializeCustomer(customer) });
    }

    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      blocked
        ? {
            $set: {
              isBlocked: true,
              blockType: "manual",
              paymentBlock: null,
              blockReason: reason,
              blockedAt: new Date(),
              blockedByUserId: req.user?._id || null,
            },
          }
        : buildUnblockUpdate(),
      { new: true },
    ).lean();

    if (!customer) return res.status(404).json({ message: "Customer not found" });
    return res.json({ customer: serializeCustomer(customer) });
  } catch (error) {
    console.error("UPDATE CUSTOMER BLOCK ERROR:", error);
    return res.status(error.status || 500).json({ message: error.message });
  }
});

router.post("/block-by-phone", requireAuth, requireAdmin, async (req, res) => {
  try {
    const phone = String(req.body?.phone || "").trim();
    const normalizedPhone = normalizeCustomerPhone(phone);
    const blocked = req.body?.blocked !== false;
    const reason = String(req.body?.reason || "").trim();
    const name = cleanCustomerName(req.body?.name || "");

    if (!normalizedPhone) {
      return res.status(400).json({ message: "יש להזין מספר טלפון תקין" });
    }

    let customer = await Customer.findOne({ normalizedPhone });
    if (!customer) {
      if (!blocked) {
        return res.status(404).json({ message: "לא נמצא לקוח עם מספר הטלפון הזה" });
      }
      customer = await upsertCustomer({
        name: name || "לקוח חסום",
        phone,
        trusted: false,
        source: "admin_block",
      });
    }

    customer.isBlocked = blocked;
    customer.blockType = "manual";
    customer.paymentBlock = null;
    customer.blockReason = blocked ? reason : "";
    customer.blockedAt = blocked ? new Date() : null;
    customer.blockedByUserId = blocked ? req.user?._id || null : null;
    await customer.save();

    return res.json({ customer: serializeCustomer(customer) });
  } catch (error) {
    console.error("UPDATE CUSTOMER BLOCK BY PHONE ERROR:", error);
    return res.status(500).json({ message: error.message });
  }
});

router.post("/", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { name, phone, trusted = true } = req.body || {};
    if (!phone) return res.status(400).json({ message: "phone is required" });

    const customer = await upsertCustomer({
      name,
      phone,
      trusted,
      source: "admin",
      verifiedAt: trusted ? new Date() : null,
    });

    return res.status(201).json({ customer: serializeCustomer(customer) });
  } catch (error) {
    console.error("CREATE CUSTOMER ERROR:", error);
    return res.status(500).json({ message: error.message });
  }
});

router.post("/import", requireAuth, requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body?.customers) ? req.body.customers : [];
    let imported = 0;
    let skipped = 0;

    for (const row of rows) {
      const phone = row?.phone;
      const normalizedPhone = normalizeCustomerPhone(phone);
      if (!normalizedPhone) {
        skipped += 1;
        continue;
      }

      await upsertCustomer({
        name: cleanCustomerName(row?.name),
        phone,
        trusted: true,
        source: "pdf_import",
        verifiedAt: new Date(),
      });
      imported += 1;
    }

    return res.json({ imported, skipped });
  } catch (error) {
    console.error("IMPORT CUSTOMERS ERROR:", error);
    return res.status(500).json({ message: error.message });
  }
});

router.post(
  "/broadcast-whatsapp",
  requireAuth,
  requireAdmin,
  async (req, res) => {
    try {
      const message = String(req.body?.message || "").trim();
      const trustedOnly = req.body?.trustedOnly !== false;
      const testMode = req.body?.testMode === true;
      const confirmAll = req.body?.confirmAll === "SEND_TO_ALL_CUSTOMERS";

      if (!message) {
        return res.status(400).json({ message: "message is required" });
      }

      if (!testMode && !confirmAll) {
        return res.status(400).json({
          message:
            "Real broadcast is blocked unless confirmAll is SEND_TO_ALL_CUSTOMERS. Use test mode first.",
        });
      }

      let targetCustomers = BROADCAST_TEST_RECIPIENTS;

      if (!testMode) {
        const filter = trustedOnly ? { trusted: true } : {};
        const customers = await Customer.find(filter)
          .select("name phone normalizedPhone trusted")
          .lean();

        const seenPhones = new Set();
        targetCustomers = customers
          .map((customer) => ({
            ...customer,
            phone:
              normalizeCustomerPhone(customer.phone) ||
              customer.normalizedPhone ||
              "",
          }))
          .filter((customer) => {
            if (!customer.phone || seenPhones.has(customer.phone)) return false;
            seenPhones.add(customer.phone);
            return true;
          });
      }

      const results = [];
      for (let offset = 0; offset < targetCustomers.length; offset += BROADCAST_CONCURRENCY) {
        if (offset > 0) await wait(offset % BROADCAST_BATCH_SIZE === 0 ? 2000 : 250);
        const group = targetCustomers.slice(offset, offset + BROADCAST_CONCURRENCY);
        results.push(...await Promise.allSettled(
          group.map((customer) => sendBroadcastRecipient(customer, message)),
        ));
      }

      const sent = results.filter((result) => result.status === "fulfilled");
      const failed = results
        .map((result, index) => ({ result, customer: targetCustomers[index] }))
        .filter((item) => item.result.status === "rejected")
        .map((item) => ({
          _id: String(item.customer._id),
          name: item.customer.name || "",
          phone: item.customer.phone || "",
          error:
            item.result.status === "rejected"
              ? item.result.reason?.message || "Failed to send"
              : "",
        }));

      return res.json({
        ok: true,
        trustedOnly,
        testMode,
        total: targetCustomers.length,
        sent: sent.length,
        failed: failed.length,
        failures: failed.slice(0, 20),
      });
    } catch (error) {
      console.error("BROADCAST CUSTOMERS WHATSAPP ERROR:", error);
      return res.status(500).json({ message: error.message });
    }
  },
);

module.exports = router;
