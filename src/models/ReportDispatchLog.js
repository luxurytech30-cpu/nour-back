const mongoose = require("mongoose");

const reportDispatchLogSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["daily", "monthly"],
      required: true,
    },
    key: {
      type: String,
      required: true,
      unique: true,
    },
    sentAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["pending", "sent", "failed"],
      default: "sent",
      index: true,
    },
    attemptCount: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
    meta: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true },
);

module.exports = mongoose.model("ReportDispatchLog", reportDispatchLogSchema);
