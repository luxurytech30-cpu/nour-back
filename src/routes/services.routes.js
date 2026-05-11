const express = require("express");
const Service = require("../models/Service");
const Barber = require("../models/Barber");
const { requireAuth } = require("../middleware/auth");
const { requireAdmin, requireMainAdmin } = require("../middleware/admin");
const { buildPublicServiceList } = require("../utils/barberServices");
const router = express.Router();

/**
 * PUBLIC
 * GET /api/services?active=1
 */
router.get("/", async (req, res) => {
  try {
    const onlyActive = String(req.query.active || "") === "1";
    const barberId = String(req.query.barberId || "").trim();

    if (onlyActive) {
      const services = await buildPublicServiceList({
        barberId: barberId || null,
      });
      return res.json({ services });
    }

    const services = await Service.find({}).sort({ sortOrder: 1, createdAt: -1 });

    res.json({ services });
  } catch (err) {
    console.error("LIST SERVICES ERROR:", err);
    res.status(500).json({ message: "Failed to list services" });
  }
});

/**
 * ADMIN
 */
router.get("/admin/all", requireAuth, requireAdmin, async (req, res) => {
  try {
    const barbers = await Barber.find({})
      .select("_id barberServices")
      .lean();

    const assignmentCounts = new Map();
    for (const barber of barbers) {
      for (const item of barber.barberServices || []) {
        const serviceId = String(item?.serviceId || "");
        if (!serviceId) continue;
        assignmentCounts.set(serviceId, (assignmentCounts.get(serviceId) || 0) + 1);
      }
    }

    const services = await Service.find({}).sort({
      sortOrder: 1,
      createdAt: -1,
    });

    res.json({
      services: services.map((service) => ({
        ...service.toObject(),
        assignedBarbersCount: assignmentCounts.get(String(service._id)) || 0,
      })),
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to list services" });
  }
});

router.post("/admin",requireAuth, requireMainAdmin, async (req, res) => {
  try {
    const { name, price, durationMin } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: "name is required" });
    }

    if (price === undefined || durationMin === undefined) {
      return res
        .status(400)
        .json({ message: "price and durationMin are required" });
    }

    const cleanName = String(name).trim();

    const generatedKey = cleanName
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^\w\u0590-\u05ff-]+/g, "");

    const created = await Service.create({
      key: generatedKey,
      name: cleanName,
      price: Number(price),
      durationMin: Number(durationMin),
      isActive: req.body.isActive ?? true,
      sortOrder: Number(req.body.sortOrder ?? 0),
      description: String(req.body.description ?? "").trim(),
    });

    res.status(201).json({ service: created });
  } catch (err) {
    console.error("CREATE SERVICE ERROR:", err);

    if (String(err?.code) === "11000") {
      return res
        .status(409)
        .json({ message: "Service name/key already exists" });
    }

    res.status(500).json({ message: "Failed to create service" });
  }
});
router.patch("/admin/:id",requireAuth, requireMainAdmin, async (req, res) => {
  try {
    const { name, price, durationMin, isActive, sortOrder, description } =
      req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: "name is required" });
    }

    const cleanName = String(name).trim();

    const generatedKey = cleanName
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^\w\u0590-\u05ff-]+/g, "");

    const newPrice = Number(price);
    const newDurationMin = Number(durationMin);

    const existing = await Service.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ message: "Service not found" });
    }

    const priceChanged = existing.price !== newPrice;
    const durationChanged = existing.durationMin !== newDurationMin;

    const updated = await Service.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          key: generatedKey,
          name: cleanName,
          price: newPrice,
          durationMin: newDurationMin,
          isActive: isActive ?? true,
          sortOrder: Number(sortOrder ?? 0),
          description: String(description ?? "").trim(),
        },
      },
      { new: true },
    );

    if (priceChanged || durationChanged) {
      const update = {};
      if (priceChanged) update["barberServices.$[elem].price"] = newPrice;
      if (durationChanged) update["barberServices.$[elem].durationMin"] = newDurationMin;

      await Barber.updateMany(
        { "barberServices.serviceId": existing._id },
        { $set: update },
        { arrayFilters: [{ "elem.serviceId": existing._id }] },
      );
    }

    res.json({ service: updated });
  } catch (err) {
    console.error("UPDATE SERVICE ERROR:", err);

    if (String(err?.code) === "11000") {
      return res
        .status(409)
        .json({ message: "Service name/key already exists" });
    }

    res.status(500).json({ message: "Failed to update service" });
  }
});

router.delete("/admin/:id", requireAuth, requireMainAdmin, async (req, res) => {
  try {
    const deleted = await Service.findByIdAndDelete(req.params.id);

    if (!deleted) {
      return res.status(404).json({ message: "Service not found" });
    }

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ message: "Failed to delete service" });
  }
});

module.exports = router;
