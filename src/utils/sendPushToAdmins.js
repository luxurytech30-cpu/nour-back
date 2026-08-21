const AdminDevice = require("../models/AdminDevice");
const User = require("../models/User");
const admin = require("../config/firebaseAdmin");

function buildAdminPushPayload({ tokens, title, body, data, barberId }) {
  return {
    tokens,
    // Use a data-only message. A top-level Firebase `notification` is shown
    // automatically by the browser in the background; our service worker also
    // shows it, which resulted in two notifications for one appointment.
    data: Object.fromEntries(
      Object.entries({
        ...data,
        title,
        body,
        barberId: barberId ? String(barberId) : "",
      }).map(([key, value]) => [key, String(value)]),
    ),
    webpush: {
      headers: {
        Urgency: "high",
      },
      fcmOptions: {
        link: "/admin",
      },
    },
  };
}

async function sendPushToRelevantAdmins({
  title,
  body,
  data = {},
  barberId = null,
  includeMainAdmins = false,
}) {
  try {
    console.log("========== PUSH START ==========");
    console.log("INPUT:", {
      title,
      body,
      data,
      barberId: barberId ? String(barberId) : null,
      includeMainAdmins,
    });

    const userQuery = {
      role: "admin",
      $or: [],
    };

    if (includeMainAdmins) {
      userQuery.$or.push({ isMainAdmin: true });
    }

    if (barberId) {
      userQuery.$or.push({ barberId });
    }

    if (!userQuery.$or.length) {
      console.log("NO TARGET CONDITIONS");
      console.log("========== PUSH END ==========");
      return;
    }

    const targetUsers = await User.find(userQuery).select("_id barberId isMainAdmin").lean();
    const targetUserIds = [...new Set(targetUsers.map((user) => String(user._id)).filter(Boolean))];

    console.log(
      "TARGET PUSH USERS:",
      targetUsers.map((user) => ({
        _id: String(user._id),
        barberId: user.barberId ? String(user.barberId) : null,
        isMainAdmin: !!user.isMainAdmin,
      })),
    );

    if (!targetUserIds.length) {
      console.log("NO TARGET USERS");
      console.log("========== PUSH END ==========");
      return;
    }

    const allDevices = await AdminDevice.find({
      enabled: true,
      userId: { $in: targetUserIds },
    }).lean();

    // Keep only the most recently seen device per user
    const latestByUser = new Map();
    for (const d of allDevices) {
      const uid = String(d.userId);
      const t = (d.lastSeenAt || d.createdAt || new Date(0)).getTime();
      const prev = latestByUser.get(uid);
      if (!prev || t > (prev.lastSeenAt || prev.createdAt || new Date(0)).getTime()) {
        latestByUser.set(uid, d);
      }
    }
    const devices = Array.from(latestByUser.values());

    console.log(
      "MATCHED DEVICES (latest per user):",
      devices.map((d) => ({
        _id: String(d._id),
        tokenPreview: d.token ? `${d.token.slice(0, 20)}...` : null,
        barberId: d.barberId ? String(d.barberId) : null,
        isMainAdmin: !!d.isMainAdmin,
        role: d.role || null,
        userId: d.userId ? String(d.userId) : null,
        enabled: d.enabled,
        platform: d.platform || null,
        lastSeenAt: d.lastSeenAt || null,
      })),
    );

    const tokens = devices.map((d) => d.token).filter(Boolean);

    console.log(
      "TARGET PUSH TOKENS:",
      tokens.map((t) => `${t.slice(0, 20)}...`),
    );

    const payload = buildAdminPushPayload({
      tokens,
      title,
      body,
      data,
      barberId,
    });

    console.log("TARGET PUSH PAYLOAD:", {
      ...payload,
      tokens: payload.tokens.map((t) => `${t.slice(0, 20)}...`),
    });

    if (!tokens.length) {
      console.log("NO TOKENS TO SEND");
      console.log("========== PUSH END ==========");
      return;
    }

    const response = await admin.messaging().sendEachForMulticast(payload);

    console.log("PUSH SUCCESS:", response.successCount);
    console.log("PUSH FAIL:", response.failureCount);

    response.responses.forEach((r, i) => {
      console.log(`PUSH RESULT [${i}]`, {
        tokenPreview: tokens[i] ? `${tokens[i].slice(0, 20)}...` : null,
        success: r.success,
        errorCode: r.error?.code || null,
        errorMessage: r.error?.message || null,
      });
    });

    const permanentTokenErrorCodes = new Set([
      "messaging/registration-token-not-registered",
      "messaging/invalid-registration-token",
      "messaging/invalid-argument",
    ]);

    const failedTokens = response.responses
      .map((r, i) => ({
        success: r.success,
        token: tokens[i],
        errorCode: r.error?.code || "",
      }))
      .filter(
        (x) => !x.success && permanentTokenErrorCodes.has(x.errorCode),
      )
      .map((x) => x.token);

    if (failedTokens.length) {
      console.log(
        "DISABLING INVALID TOKENS:",
        failedTokens.map((t) => `${t.slice(0, 20)}...`),
      );

      await AdminDevice.updateMany(
        { token: { $in: failedTokens } },
        { $set: { enabled: false } },
      );
    }

    console.log("========== PUSH END ==========");
  } catch (error) {
    console.error("sendPushToRelevantAdmins error:", error);
  }
}

module.exports = {
  buildAdminPushPayload,
  sendPushToRelevantAdmins,
};
