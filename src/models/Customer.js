const mongoose = require("mongoose");

const CustomerSchema = new mongoose.Schema(
  {
    name: { type: String, default: "", trim: true },
    normalizedName: { type: String, default: "", index: true },
    phone: { type: String, required: true, trim: true },
    normalizedPhone: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    trusted: { type: Boolean, default: false, index: true },
    source: {
      type: String,
      enum: [
        "pdf_import",
        "xlsx_import",
        "admin",
        "otp",
        "appointment",
        "manual",
        "admin_block",
      ],
      default: "manual",
    },
    lastVerifiedAt: { type: Date, default: null },
    isBlocked: { type: Boolean, default: false, index: true },
    blockReason: { type: String, default: "", trim: true },
    // "payment" = blocked until the customer pays (Bit) for a late / no-show
    // appointment; the barber releases it manually after payment.
    blockType: { type: String, enum: ["manual", "payment"], default: "manual" },
    paymentBlock: {
      type: new mongoose.Schema(
        {
          kind: { type: String, enum: ["late", "no_show"], default: "no_show" },
          amount: { type: Number, default: 0 },
          appointmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Appointment", default: null },
          appointmentStartAt: { type: Date, default: null },
          barberId: { type: mongoose.Schema.Types.ObjectId, ref: "Barber", default: null },
          barberName: { type: String, default: "" },
          barberPhone: { type: String, default: "" },
          serviceName: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: null,
    },
    blockedAt: { type: Date, default: null },
    blockedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

CustomerSchema.index({ updatedAt: -1 });

CustomerSchema.index({ name: "text", phone: "text", normalizedPhone: "text" });
CustomerSchema.index(
  { normalizedName: 1, normalizedPhone: 1 },
  {
    unique: true,
    partialFilterExpression: {
      normalizedName: { $type: "string", $gt: "" },
      normalizedPhone: { $type: "string", $gt: "" },
    },
  },
);

module.exports = mongoose.model("Customer", CustomerSchema);
