const Barber = require("../models/Barber");
const User = require("../models/User");
const { normalizeIsraeliPhone } = require("./sendMessageWa");

async function resolveUserBarberId(user) {
  if (!user) return null;

  if (user.barberId) {
    const existingBarber = await Barber.findById(user.barberId)
      .select("_id")
      .lean();
    if (existingBarber?._id) return existingBarber._id;
  }

  const userPhone = normalizeIsraeliPhone(user.phone);
  if (!userPhone) return null;

  const barbers = await Barber.find({ phone: { $ne: "" } })
    .select("_id phone")
    .lean();

  const barberByPhone = barbers.find(
    (barber) => normalizeIsraeliPhone(barber.phone) === userPhone,
  );

  if (!barberByPhone?._id) return null;

  if (user._id) {
    await User.updateOne(
      { _id: user._id },
      { $set: { barberId: barberByPhone._id } },
    );
  }

  return barberByPhone._id;
}

module.exports = { resolveUserBarberId };
