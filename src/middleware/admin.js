const Barber = require("../models/Barber");
const User = require("../models/User");
const { resolveUserBarberId } = require("../utils/resolveUserBarberId");

const MAIN_ADMIN_BARBER_NAME =
  process.env.MAIN_ADMIN_BARBER_NAME || "\u05e0\u05d5\u05e8";

function normalizeName(value) {
  return String(value || "").trim().toLowerCase();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({ message: "Forbidden" });
  }

  next();
}

async function getMainAdminStatusForUser(user, { currentUser, resolvedBarberId } = {}) {
  if (!user || user.role !== "admin") return false;

  // currentUser is only supplied by callers that have just read it from MongoDB.
  const dbUser = currentUser || (user._id ? await User.findById(user._id).lean() : null);
  const sourceUser = dbUser || user;
  if (sourceUser.isMainAdmin === true) return true;

  const barberId = resolvedBarberId !== undefined
    ? resolvedBarberId
    : await resolveUserBarberId(sourceUser);

  if (!barberId) return false;

  const barber = await Barber.findById(barberId).select("_id name").lean();
  const isMainAdmin =
    normalizeName(barber?.name) === normalizeName(MAIN_ADMIN_BARBER_NAME);

  if (dbUser && dbUser.isMainAdmin !== isMainAdmin) {
    await User.updateOne({ _id: dbUser._id }, { $set: { isMainAdmin } });
  }

  return isMainAdmin;
}

async function requireMainAdmin(req, res, next) {
  try {
    if (req.user?.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }

    const isMainAdmin = await getMainAdminStatusForUser(req.user);
    if (!isMainAdmin) {
      return res.status(403).json({ message: "Main admin only" });
    }

    req.user.isMainAdmin = true;
    next();
  } catch (error) {
    console.error("requireMainAdmin error:", error);
    res.status(500).json({ message: "Failed to check admin permissions" });
  }
}

async function getAuthorizedBarberId(req) {
  if (!req.user || req.user.role !== "admin") return null;
  return resolveUserBarberId(req.user);
}

module.exports = {
  requireAdmin,
  requireMainAdmin,
  getMainAdminStatusForUser,
  getAuthorizedBarberId,
};

