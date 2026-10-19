const router = require("express").Router();
const Barber = require("../models/Barber");
const User = require("../models/User");
const Service = require("../models/Service");
const {
  requireAdmin,
  requireMainAdmin,
  getMainAdminStatusForUser,
  getAuthorizedBarberId,
} = require("../middleware/admin");
const { requireAuth } = require("../middleware/auth");
const {
  hydrateBarberServices,
  normalizeBarberServicesInput,
} = require("../utils/barberServices");

const upload = require("../middleware/upload");
const cloudinary = require("../config/cloudinary");
const streamifier = require("streamifier");
const MAIN_ADMIN_BARBER_NAME =
  process.env.MAIN_ADMIN_BARBER_NAME || "\u05e0\u05d5\u05e8";

function isMainAdminBarberName(name) {
  return (
    String(name || "").trim().toLowerCase() ===
    String(MAIN_ADMIN_BARBER_NAME || "").trim().toLowerCase()
  );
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

function uploadBufferToCloudinary(fileBuffer, folder) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      },
    );

    streamifier.createReadStream(fileBuffer).pipe(stream);
  });
}

function parseMaybeJSON(v) {
  if (v === undefined || v === null) return v;
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s) return v;
  if (!(s.startsWith("{") || s.startsWith("["))) return v;
  try {
    return JSON.parse(s);
  } catch {
    return v;
  }
}

function toBool(v, def = undefined) {
  if (v === undefined || v === null || v === "") return def;
  if (typeof v === "boolean") return v;
  return String(v) === "true";
}

function toNum(v, def = undefined) {
  if (v === undefined || v === null || v === "") return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function pickBody(req) {
  const b = { ...(req.body || {}) };

  b.weeklyHours = parseMaybeJSON(b.weeklyHours);
  b.weeklyBreaks = parseMaybeJSON(b.weeklyBreaks);
  b.overrides = parseMaybeJSON(b.overrides);
  b.barberServices = parseMaybeJSON(b.barberServices);

  if ("isActive" in b) b.isActive = toBool(b.isActive, true);
  if ("slotMinutes" in b) b.slotMinutes = toNum(b.slotMinutes, 30);
  if ("sortOrder" in b) b.sortOrder = toNum(b.sortOrder, 0);
  if ("isMainAdmin" in b) b.isMainAdmin = toBool(b.isMainAdmin, false);

  if (typeof b.name === "string") b.name = b.name.trim();
  if (typeof b.phone === "string") b.phone = b.phone.trim();
  if (typeof b.timezone === "string") b.timezone = b.timezone.trim();
  if (typeof b.username === "string") b.username = b.username.trim();
  if (typeof b.password === "string") b.password = b.password.trim();

  return b;
}

async function serializeBarber(barber, catalogMap = null) {
  if (!barber) return null;
  const plain = typeof barber.toObject === "function" ? barber.toObject() : barber;

  return {
    ...plain,
    barberServices: await hydrateBarberServices(plain.barberServices || [], catalogMap),
  };
}

// ---------- GET list ----------
router.get("/", async (req, res) => {
  try {
    const all = String(req.query.all || "false") === "true";
    const activeOnly = String(req.query.activeOnly || "false") === "true";

    const filter = {};
    if (!all) filter.isActive = true;
    if (activeOnly) filter.isActive = true;

    if (all) {
      await requireAuth(req, res, async () => {});
      if (res.headersSent) return;

      if (req.user?.role !== "admin") {
        return res.status(403).json({ message: "Forbidden" });
      }

      const isMainAdmin = await getMainAdminStatusForUser(req.user);
      if (!isMainAdmin) {
        const barberId = await getAuthorizedBarberId(req);
        if (!barberId) return res.json([]);
        filter._id = barberId;
      }
    }

    if (!all) {
      // Public callers need no linked login accounts. Join the small assigned
      // service catalog on MongoDB so this read requires one network round trip.
      const list = await Barber.aggregate([
        { $match: filter },
        { $sort: { sortOrder: 1, createdAt: 1 } },
        { $lookup: { from: Service.collection.name, localField: "barberServices.serviceId",
          foreignField: "_id", as: "serviceCatalog" } },
      ]);
      const catalog = new Map(list.flatMap(b => b.serviceCatalog || []).map(s => [String(s._id), s]));
      return res.json(await Promise.all(list.map(({ serviceCatalog, ...barber }) => serializeBarber(barber, catalog))));
    }

    const list = await Barber.find(filter)
      .sort({ sortOrder: 1, createdAt: 1 })
      .lean();

    const barberIds = list.map((b) => b._id);
    const serviceIds = [...new Set(list.flatMap(b =>
      normalizeBarberServicesInput(b.barberServices || []).map(s => s.serviceId)))];
    const [linkedUsers, catalog] = await Promise.all([
      User.find({ barberId: { $in: barberIds } })
        .select("_id username phone role barberId isMainAdmin").lean(),
      Service.find({ _id: { $in: serviceIds } }).lean(),
    ]);
    const catalogMap = new Map(catalog.map(s => [String(s._id), s]));

    const userMap = new Map(linkedUsers.map((u) => [String(u.barberId), u]));

    const enriched = await Promise.all(
      list.map(async (barber) => {
        const linkedUser = userMap.get(String(barber._id));
        return {
          ...(await serializeBarber(barber, catalogMap)),
          linkedUser: linkedUser
            ? {
                ...linkedUser,
                isMainAdmin: isMainAdminBarberName(barber.name),
              }
            : null,
        };
      }),
    );

    res.json(enriched);
  } catch (e) {
    console.error("GET /api/barbers ERROR:", e);
    res.status(500).json({ message: e.message });
  }
});

// ---------- GET one ----------
router.get("/:id", async (req, res) => {
  try {
    const barber = await Barber.findById(req.params.id).lean();
    if (!barber) return res.status(404).json({ message: "Not found" });

    const linkedUser = await User.findOne({ barberId: barber._id })
      .select("_id username phone role barberId isMainAdmin")
      .lean();

    res.json({
      ...(await serializeBarber(barber)),
      linkedUser: linkedUser
        ? {
            ...linkedUser,
            isMainAdmin: isMainAdminBarberName(barber.name),
          }
        : null,
    });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

// ---------- CREATE (admin) ----------
router.post(
  "/",
  requireAuth,
  requireMainAdmin,
  upload.single("image"),
  async (req, res) => {
    try {
      const b = pickBody(req);

      if (!b.name) {
        return res.status(400).json({ message: "Name is required" });
      }

      if (!b.username) {
        return res.status(400).json({ message: "Username is required" });
      }

      if (!b.password) {
        return res.status(400).json({ message: "Password is required" });
      }

      const existingUsername = await User.findOne({
        username: b.username,
      }).lean();
      if (existingUsername) {
        return res.status(400).json({ message: "שם המשתמש כבר קיים" });
      }

      if (req.file) {
        const up = await uploadBufferToCloudinary(
          req.file.buffer,
          "nour/barbers",
        );
        b.image = {
          url: up.secure_url,
          publicId: up.public_id,
        };
      }

      const createdBarber = await Barber.create({
        name: b.name,
        phone: b.phone || "",
        isActive: b.isActive ?? true,
        sortOrder: b.sortOrder ?? 0,
        image: b.image || undefined,
        weeklyHours: b.weeklyHours || getDefaultWeeklyHours(),
        weeklyBreaks: b.weeklyBreaks || getDefaultWeeklyBreaks(),
        overrides: Array.isArray(b.overrides) ? b.overrides : [],
        slotMinutes: b.slotMinutes || 30,
        timezone: b.timezone || "Asia/Jerusalem",
        barberServices: normalizeBarberServicesInput(b.barberServices || []),
      });

      const createdUser = await User.create({
        name: b.name,
        username: b.username,
        password: b.password,
        phone: b.phone || "",
        role: "admin",
        barberId: createdBarber._id,
        isMainAdmin: isMainAdminBarberName(createdBarber.name),
      });

      res.json({
        barber: await serializeBarber(createdBarber),
        user: {
          _id: createdUser._id,
          name: createdUser.name,
          username: createdUser.username,
          phone: createdUser.phone,
          role: createdUser.role,
          barberId: createdUser.barberId,
          isMainAdmin: createdUser.isMainAdmin,
        },
      });
    } catch (e) {
      console.error("POST /api/barbers ERROR:", e);
      res.status(500).json({ message: e.message });
    }
  },
);

// ---------- UPDATE (admin) ----------
router.patch(
  "/:id",
  requireAuth,
  requireMainAdmin,
  upload.single("image"),
  async (req, res) => {
    try {
      const b = pickBody(req);

      const barber = await Barber.findById(req.params.id);
      if (!barber) return res.status(404).json({ message: "Not found" });

      if (b.username) {
        const existingUsername = await User.findOne({
          username: b.username,
          barberId: { $ne: barber._id },
        }).lean();

        if (existingUsername) {
          return res.status(400).json({ message: "שם המשתמש כבר קיים" });
        }
      }

      if (req.file) {
        if (barber.image?.publicId) {
          try {
            await cloudinary.uploader.destroy(barber.image.publicId);
          } catch (err) {
            console.error("Failed to delete old Cloudinary image:", err);
          }
        }

        const up = await uploadBufferToCloudinary(
          req.file.buffer,
          "nour/barbers",
        );
        b.image = {
          url: up.secure_url,
          publicId: up.public_id,
        };
      }

      if (typeof b.name !== "undefined") barber.name = b.name;
      if (typeof b.phone !== "undefined") barber.phone = b.phone;
      if (typeof b.isActive !== "undefined") barber.isActive = b.isActive;
      if (typeof b.sortOrder !== "undefined") barber.sortOrder = b.sortOrder;
      if (typeof b.slotMinutes !== "undefined")
        barber.slotMinutes = b.slotMinutes;
      if (typeof b.timezone !== "undefined") barber.timezone = b.timezone;
      if (typeof b.weeklyHours !== "undefined")
        barber.weeklyHours = b.weeklyHours;
      if (typeof b.weeklyBreaks !== "undefined")
        barber.weeklyBreaks = b.weeklyBreaks;
      if (typeof b.overrides !== "undefined") barber.overrides = b.overrides;
      if (typeof b.barberServices !== "undefined") {
        barber.barberServices = normalizeBarberServicesInput(b.barberServices);
      }
      if (typeof b.image !== "undefined") barber.image = b.image;

      await barber.save();

      let linkedUser = await User.findOne({ barberId: barber._id });

      if (linkedUser) {
        if (typeof b.name !== "undefined") linkedUser.name = b.name;
        if (typeof b.phone !== "undefined") linkedUser.phone = b.phone;
        if (typeof b.username !== "undefined" && b.username)
          linkedUser.username = b.username;
        if (typeof b.password !== "undefined" && b.password)
          linkedUser.password = b.password;
        linkedUser.isMainAdmin = isMainAdminBarberName(barber.name);

        linkedUser.role = "admin";
        linkedUser.barberId = barber._id;

        await linkedUser.save();
      } else if (b.username && b.password) {
        linkedUser = await User.create({
          name: barber.name,
          username: b.username,
          password: b.password,
          phone: barber.phone || "",
          role: "admin",
          barberId: barber._id,
          isMainAdmin: isMainAdminBarberName(barber.name),
        });
      }

      res.json({
        barber: await serializeBarber(barber),
        user: linkedUser
          ? {
              _id: linkedUser._id,
              name: linkedUser.name,
              username: linkedUser.username,
              phone: linkedUser.phone,
              role: linkedUser.role,
              barberId: linkedUser.barberId,
              isMainAdmin: linkedUser.isMainAdmin,
            }
          : null,
      });
    } catch (e) {
      console.error("PATCH /api/barbers/:id ERROR:", e);
      res.status(500).json({ message: e.message });
    }
  },
);

// ---------- DELETE (admin) ----------
router.delete("/:id", requireAuth, requireMainAdmin, async (req, res) => {
  try {
    const barber = await Barber.findById(req.params.id);
    if (!barber) return res.status(404).json({ message: "Not found" });

    if (barber.image?.publicId) {
      try {
        await cloudinary.uploader.destroy(barber.image.publicId);
      } catch {}
    }

    await User.deleteMany({ barberId: barber._id });
    await barber.deleteOne();

    res.json({ deleted: true });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

module.exports = router;

