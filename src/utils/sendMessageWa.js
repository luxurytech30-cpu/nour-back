const axios = require("axios");

// ── Green API (disabled) ──────────────────────────────────────────────────────
// const GREEN_API_URL = process.env.GREEN_API_URL || "https://api.green-api.com";
// const GREEN_ID_INSTANCE = process.env.GREEN_ID_INSTANCE;
// const GREEN_API_TOKEN_INSTANCE = process.env.GREEN_API_TOKEN_INSTANCE;
//
// async function sendWhatsAppMessage(chatId, message) {
//   if (!GREEN_ID_INSTANCE || !GREEN_API_TOKEN_INSTANCE) {
//     throw new Error("Missing Green API credentials");
//   }
//   const url = `${GREEN_API_URL}/waInstance${GREEN_ID_INSTANCE}/sendMessage/${GREEN_API_TOKEN_INSTANCE}`;
//   const { data } = await axios.post(url, { chatId, message });
//   return data;
// }
//
// async function sendWhatsAppToPhone(phone, message) {
//   const chatId = toChatId(phone);
//   if (!chatId) throw new Error("Invalid phone for WhatsApp");
//   return sendWhatsAppMessage(chatId, message);
// }
// ─────────────────────────────────────────────────────────────────────────────

const META_WA_TOKEN = process.env.META_WA_TOKEN;
const META_WA_PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID;
const META_WA_BROADCAST_TEMPLATE = process.env.META_WA_BROADCAST_TEMPLATE || "bc";

function normalizeIsraeliPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");

  if (!digits) return "";
  if (digits.startsWith("972")) return digits;
  if (digits.startsWith("0")) return `972${digits.slice(1)}`;

  return digits;
}

function toChatId(phone) {
  const normalized = normalizeIsraeliPhone(phone);
  if (!normalized) return "";
  return `${normalized}@c.us`;
}

// Stubs so existing imports don't break at runtime
async function sendWhatsAppMessage(_chatId, _message) {
  console.log("sendWhatsAppMessage: Green API disabled");
}

async function sendWhatsAppToPhone(_phone, _message) {
  console.log("sendWhatsAppToPhone: Green API disabled");
}

// ── Meta WhatsApp Business API ────────────────────────────────────────────────

async function sendMetaTemplate(phone, templateName, parameters) {
  if (!META_WA_TOKEN || !META_WA_PHONE_NUMBER_ID) {
    throw new Error("Missing Meta WhatsApp credentials");
  }

  const to = normalizeIsraeliPhone(phone);
  if (!to) throw new Error("Invalid phone for WhatsApp");

  const url = `https://graph.facebook.com/v23.0/${META_WA_PHONE_NUMBER_ID}/messages`;

  const body = {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: templateName,
      language: { code: "he" },
      components: [
        {
          type: "body",
          parameters: parameters.map((text) => ({ type: "text", text })),
        },
      ],
    },
  };

  try {
    const { data } = await axios.post(url, body, {
      headers: {
        Authorization: `Bearer ${META_WA_TOKEN}`,
        "Content-Type": "application/json",
      },
    });
    return data;
  } catch (err) {
    const metaError = err?.response?.data?.error;
    const message = metaError
      ? `Meta API error ${metaError.code}: ${metaError.message} (${metaError.error_data?.details || ""})`
      : err.message;
    console.error("[Meta WA] sendMetaTemplate failed:", JSON.stringify(err?.response?.data || err.message));
    throw new Error(message);
  }
}

async function sendAppointmentSuccessTemplate(
  phone,
  { customerName, barberName, service, date, time },
) {
  return sendMetaTemplate(phone, "success", [
    customerName,
    barberName,
    service,
    date,
    time,
  ]);
}

async function sendAppointmentEditTemplate(
  phone,
  { customerName, barberName, service, date, time },
) {
  return sendMetaTemplate(phone, "edit", [
    customerName,
    barberName,
    service,
    date,
    time,
  ]);
}

async function sendAppointmentCancelTemplate(
  phone,
  { customerName, barberName, service, date, time },
) {
  return sendMetaTemplate(phone, "cancel", [
    customerName,
    barberName,
    service,
    date,
    time,
  ]);
}

async function sendVerifyTemplate(phone, { code }) {
  if (!META_WA_TOKEN || !META_WA_PHONE_NUMBER_ID) {
    throw new Error("Missing Meta WhatsApp credentials");
  }

  const to = normalizeIsraeliPhone(phone);
  if (!to) throw new Error("Invalid phone for WhatsApp");

  const codeStr = String(code);
  const url = `https://graph.facebook.com/v23.0/${META_WA_PHONE_NUMBER_ID}/messages`;

  const body = {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: "verify",
      language: { code: "he" },
      components: [
        {
          type: "body",
          parameters: [{ type: "text", text: codeStr }],
        },
        {
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: codeStr }],
        },
      ],
    },
  };

  try {
    const { data } = await axios.post(url, body, {
      headers: {
        Authorization: `Bearer ${META_WA_TOKEN}`,
        "Content-Type": "application/json",
      },
    });
    return data;
  } catch (err) {
    const metaError = err?.response?.data?.error;
    const message = metaError
      ? `Meta API error ${metaError.code}: ${metaError.message} (${metaError.error_data?.details || ""})`
      : err.message;
    console.error("[Meta WA] sendVerifyTemplate failed:", JSON.stringify(err?.response?.data || err.message));
    throw new Error(message);
  }
}

async function sendReminderTemplate(
  phone,
  { customerName, barberName, service, date, time },
) {
  return sendMetaTemplate(phone, "reminder", [
    customerName,
    barberName,
    service,
    date,
    time,
  ]);
}

// month: Hebrew month label e.g. "מרץ 2026"
// totalRevenue, norRevenue, tarakRevenue: strings or numbers
async function sendMonthlyReportTemplate(
  phone,
  { month, totalRevenue, norRevenue, tarakRevenue },
) {
  return sendMetaTemplate(phone, "month_rep", [
    month,
    String(totalRevenue),
    String(norRevenue),
    String(tarakRevenue),
  ]);
}

// barbers: [{ name, count, revenue }, ...]
async function sendDailyReportTemplate(phone, { date, barbers }) {
  if (!META_WA_TOKEN || !META_WA_PHONE_NUMBER_ID) {
    throw new Error("Missing Meta WhatsApp credentials");
  }

  const to = normalizeIsraeliPhone(phone);
  if (!to) throw new Error("Invalid phone for WhatsApp");

  const url = `https://graph.facebook.com/v23.0/${META_WA_PHONE_NUMBER_ID}/messages`;

  const parameters = [
    { type: "text", text: date },
    ...barbers.flatMap((b) => [
      { type: "text", text: b.name },
      { type: "text", text: String(b.count) },
      { type: "text", text: String(b.revenue) },
    ]),
  ];

  try {
    const { data } = await axios.post(
      url,
      {
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: "month_report",
          language: { code: "en" },
          components: [{ type: "body", parameters }],
        },
      },
      {
        headers: {
          Authorization: `Bearer ${META_WA_TOKEN}`,
          "Content-Type": "application/json",
        },
        timeout: 15000,
      },
    );

    return data;
  } catch (err) {
    const metaError = err?.response?.data?.error;
    const message = metaError
      ? `Meta API error ${metaError.code}: ${metaError.message} (${metaError.error_data?.details || ""})`
      : err.message;
    console.error("[Meta WA] sendDailyReportTemplate failed:", JSON.stringify(err?.response?.data || err.message));
    throw new Error(message);
  }
}

async function sendBroadcastTemplate(phone, { message }) {
  if (!META_WA_BROADCAST_TEMPLATE) {
    throw new Error(
      "Missing broadcast template. Create an approved Meta WhatsApp template with one body variable, then set META_WA_BROADCAST_TEMPLATE.",
    );
  }

  return sendMetaTemplate(phone, META_WA_BROADCAST_TEMPLATE, [
    String(message || ""),
  ]);
}

module.exports = {
  sendWhatsAppMessage,
  sendWhatsAppToPhone,
  normalizeIsraeliPhone,
  toChatId,
  sendAppointmentSuccessTemplate,
  sendAppointmentEditTemplate,
  sendAppointmentCancelTemplate,
  sendVerifyTemplate,
  sendReminderTemplate,
  sendMonthlyReportTemplate,
  sendDailyReportTemplate,
  sendBroadcastTemplate,
};
