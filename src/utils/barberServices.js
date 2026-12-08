const mongoose = require("mongoose");
const Barber = require("../models/Barber");
const Service = require("../models/Service");

function toObjectIdString(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    if (typeof value._id === "string") return value._id;
    if (value._id) return String(value._id);
    if (typeof value.toString === "function") return value.toString();
  }
  return String(value);
}

function normalizeBarberServicesInput(rawItems = []) {
  if (!Array.isArray(rawItems)) return [];

  return rawItems
    .map((item, index) => {
      const serviceId = toObjectIdString(item?.serviceId);
      if (!mongoose.isValidObjectId(serviceId)) return null;

      const price = Number(item?.price);
      const durationMin = Number(item?.durationMin);

      if (!Number.isFinite(price) || price < 0) return null;
      if (!Number.isFinite(durationMin) || durationMin < 1) return null;

      return {
        serviceId,
        price,
        durationMin,
        isActive: item?.isActive !== false,
        sortOrder: Number.isFinite(Number(item?.sortOrder))
          ? Number(item.sortOrder)
          : index,
      };
    })
    .filter(Boolean);
}

async function hydrateBarberServices(rawItems = [], catalogMap = null) {
  const items = normalizeBarberServicesInput(rawItems);
  if (!items.length) return [];

  const serviceIds = items.map((item) => item.serviceId);
  const catalog = catalogMap ? [] : await Service.find({ _id: { $in: serviceIds } }).lean();
  const serviceMap = catalogMap || new Map(catalog.map((item) => [String(item._id), item]));

  return items
    .map((item) => {
      const service = serviceMap.get(item.serviceId);
      if (!service) return null;

      return {
        serviceId: item.serviceId,
        price: item.price,
        durationMin: item.durationMin,
        isActive: item.isActive !== false,
        sortOrder: Number(item.sortOrder || 0),
        service: {
          _id: String(service._id),
          key: service.key || "",
          name: service.name || "",
          description: service.description || "",
          isActive: service.isActive !== false,
          sortOrder: Number(service.sortOrder || 0),
          defaultPrice: Number(service.price || 0),
          defaultDurationMin: Number(service.durationMin || 0),
        },
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.service.name.localeCompare(b.service.name, "he");
    });
}

async function buildPublicServiceList({ barberId = null } = {}) {
  if (barberId) {
    const barber = await Barber.findById(barberId)
      .select("_id name isActive barberServices")
      .lean();

    if (!barber || barber.isActive === false) {
      return [];
    }

    const hydrated = await hydrateBarberServices(barber.barberServices || []);

    return hydrated
      .filter(
        (item) => item.isActive !== false && item.service?.isActive !== false,
      )
      .map((item) => ({
        _id: item.service._id,
        key: item.service.key,
        name: item.service.name,
        description: item.service.description,
        price: item.price,
        durationMin: item.durationMin,
        isActive: true,
        sortOrder: item.sortOrder,
        barberIds: [String(barber._id)],
      }));
  }

  const activeBarbers = await Barber.find({ isActive: true })
    .select("_id barberServices")
    .lean();

  const allAssignments = activeBarbers.flatMap((barber) =>
    (barber.barberServices || [])
      .filter((item) => item?.isActive !== false)
      .map((item) => ({
        barberId: String(barber._id),
        ...item,
      })),
  );

  if (!allAssignments.length) {
    const fallbackServices = await Service.find({ isActive: true })
      .sort({ sortOrder: 1, createdAt: -1 })
      .lean();

    return fallbackServices.map((service) => ({
      _id: String(service._id),
      key: service.key || "",
      name: service.name || "",
      description: service.description || "",
      price: Number(service.price || 0),
      durationMin: Number(service.durationMin || 0),
      isActive: service.isActive !== false,
      sortOrder: Number(service.sortOrder || 0),
      barberIds: activeBarbers.map((barber) => String(barber._id)),
    }));
  }

  const serviceIds = allAssignments.map((item) => toObjectIdString(item.serviceId));
  const services = await Service.find({ _id: { $in: serviceIds }, isActive: true })
    .lean();
  const serviceMap = new Map(services.map((item) => [String(item._id), item]));

  const merged = new Map();

  for (const item of allAssignments) {
    const serviceId = toObjectIdString(item.serviceId);
    const service = serviceMap.get(serviceId);
    if (!service) continue;

    const existing = merged.get(serviceId);
    if (!existing) {
      merged.set(serviceId, {
        _id: serviceId,
        key: service.key || "",
        name: service.name || "",
        description: service.description || "",
        price: Number(item.price || 0),
        durationMin: Number(item.durationMin || 0),
        isActive: true,
        sortOrder: Number(item.sortOrder || service.sortOrder || 0),
        barberIds: [item.barberId],
      });
      continue;
    }

    existing.price = Math.min(existing.price, Number(item.price || 0));
    existing.durationMin = Math.min(
      existing.durationMin || Number(item.durationMin || 0),
      Number(item.durationMin || 0),
    );
    existing.sortOrder = Math.min(
      existing.sortOrder,
      Number(item.sortOrder || service.sortOrder || 0),
    );
    if (!existing.barberIds.includes(item.barberId)) {
      existing.barberIds.push(item.barberId);
    }
  }

  return Array.from(merged.values()).sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name, "he");
  });
}

function shortestServiceDuration(services, selectedDuration) {
  return services.reduce((shortest, service) => {
    const duration = Number(service.durationMin);
    return Number.isInteger(duration) && duration > 0 ? Math.min(shortest, duration) : shortest;
  }, selectedDuration);
}

async function resolveBarberServiceSelection({
  barberId,
  serviceId = null,
  serviceName = "",
  barber = null,
  includeShortestDuration = false,
}) {
  const barberDoc = barber || (await Barber.findById(barberId).lean());
  if (!barberDoc) {
    const error = new Error("Barber not found");
    error.status = 404;
    throw error;
  }

  const hydrated = await hydrateBarberServices(barberDoc.barberServices || []);
  const activeAssignments = hydrated.filter(
    (item) => item.isActive !== false && item.service?.isActive !== false,
  );

  let matched = null;
  const normalizedServiceId = toObjectIdString(serviceId);
  const normalizedServiceName = String(serviceName || "").trim().toLowerCase();

  if (normalizedServiceId) {
    matched =
      activeAssignments.find(
        (item) => String(item.serviceId) === normalizedServiceId,
      ) || null;
  }

  if (!matched && normalizedServiceName) {
    matched =
      activeAssignments.find((item) => {
        const service = item.service || {};
        return [service.name, service.key]
          .map((value) => String(value || "").trim().toLowerCase())
          .includes(normalizedServiceName);
      }) || null;
  }

  if (matched) {
    const durationMin = Number(matched.durationMin || 0);
    return {
      barber: barberDoc,
      serviceId: matched.service._id,
      serviceKey: matched.service.key || "",
      serviceName: matched.service.name || "",
      durationMin,
      shortestDurationMin: includeShortestDuration
        ? shortestServiceDuration(activeAssignments, durationMin)
        : undefined,
      price: Number(matched.price || 0),
    };
  }

  if ((barberDoc.barberServices || []).length) {
    const error = new Error("This service is not available for the selected barber");
    error.status = 400;
    throw error;
  }

  let fallbackService = null;

  if (normalizedServiceId && mongoose.isValidObjectId(normalizedServiceId)) {
    fallbackService = await Service.findById(normalizedServiceId).lean();
  }

  if (!fallbackService && normalizedServiceName) {
    fallbackService = await Service.findOne({
      $or: [
        { name: serviceName },
        { key: String(serviceName || "").trim().toLowerCase() },
      ],
    }).lean();
  }

  if (!fallbackService) {
    const error = new Error("Service not found");
    error.status = 404;
    throw error;
  }

  const durationMin = Number(fallbackService.durationMin || 0) || Number(barberDoc.slotMinutes || 30);
  const activeCatalog = includeShortestDuration
    ? await Service.find({ isActive: { $ne: false } }).select("durationMin").lean()
    : [];

  return {
    barber: barberDoc,
    serviceId: String(fallbackService._id),
    serviceKey: fallbackService.key || "",
    serviceName: fallbackService.name || "",
    durationMin,
    shortestDurationMin: includeShortestDuration
      ? shortestServiceDuration(activeCatalog, durationMin)
      : undefined,
    price: Number(fallbackService.price || 0),
  };
}

module.exports = {
  buildPublicServiceList,
  hydrateBarberServices,
  normalizeBarberServicesInput,
  resolveBarberServiceSelection,
  toObjectIdString,
};
