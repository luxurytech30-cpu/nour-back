require("dotenv").config();
const express = require("express");
const cors = require("cors");
// const session = require("express-session");
// const MongoStore = require("connect-mongo").default;
const authRoutes = require("./routes/auth.routes");
const productRoutes = require("./routes/product.routes");
const cartRoutes = require("./routes/cart.routes");
const orderRoutes = require("./routes/order.routes");
const barberRoutes = require("./routes/barber.routes");
const queueRoutes = require("./routes/queue.routes");
const courseRoutes = require("./routes/course.routes");
const appointmentsRoutes = require("./routes/appointments");
const barberScheduleRoutes = require("./routes/barberSchedule");
const servicesRoutes = require("./routes/services.routes");
const waitlistRoutes = require("./routes/waitlist");
const verfyRoutes = require("./routes/phoneVerification");
const reportsRoutes = require("./routes/reports.routes");
const adminDeviceRoutes = require("./routes/adminDevices");
const galleryRoutes = require("./routes/gallary");
const customerRoutes = require("./routes/customers.routes");
const { broadcastAdminChange } = require("./utils/realtime");

const app = express();

const allowedOrigins = [
  "https://epex-ruby.vercel.app",
  "https://apex-nine-mu.vercel.app",
  "http://localhost:8080",
  "http://localhost:8081",
  "http://192.168.1.7:8080",
  "https://epex-5a7smg6wr-luxury-techs-projects.vercel.app",
  "https://apex-nkf6x8zvc-luxury-techs-projects.vercel.app",
];

// app.set("trust proxy", 1);

// app.use(
//   cors({
//     origin(origin, callback) {
//       console.log("CORS ORIGIN:", origin);

//       if (!origin) return callback(null, true);

//       if (allowedOrigins.includes(origin)) {
//         return callback(null, true);
//       }

//       return callback(new Error(`Origin not allowed: ${origin}`));
//     },
//     credentials: true,
//     methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
//   }),
// );
app.use(require("./middleware/performance").requestPerformance);
app.use(cors({ maxAge: 600, exposedHeaders: ["Server-Timing"] }));
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (allowedOrigins.includes(req.headers.origin)) {
    res.setHeader("Timing-Allow-Origin", req.headers.origin);
  }
  next();
});
// app.use((req, res, next) => {
//   console.log("ORIGIN:", req.headers.origin);
//   console.log("COOKIE:", req.headers.cookie);
//   next();
// });

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

const realtimeResourcesByRoute = [
  ["/api/appointments", ["appointments"]],
  ["/api/barbers-schedule", ["schedule", "appointments"]],
  ["/api/barbers", ["barbers", "schedule", "appointments"]],
  ["/api/services", ["services", "barbers", "appointments"]],
  ["/api/gallery", ["gallery"]],
  ["/api/customers", ["customers"]],
  ["/api/waitlist", ["appointments"]],
];

app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    return next();
  }

  res.on("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;

    const match = realtimeResourcesByRoute.find(([route]) =>
      req.path.startsWith(route),
    );
    if (match) {
      // Creating/editing an appointment can also upsert its customer record.
      let resources = match[0] === "/api/appointments" && ["POST", "PATCH"].includes(req.method)
        ? [...match[1], "customers"] : match[1];
      // Block changes are shown on appointments (report / release buttons).
      if (match[0] === "/api/customers" && /block/.test(req.path)) {
        resources = [...resources, "appointments"];
      }
      broadcastAdminChange(resources);
    }
  });

  return next();
});

// app.use(
//   session({
//     name: "sid",
//     secret: process.env.SESSION_SECRET || "dev_secret",
//     resave: false,
//     saveUninitialized: false,
//     rolling: true,
//     store: MongoStore.create({
//       mongoUrl: process.env.MONGO_URI,
//       touchAfter: 24 * 3600,
//     }),
//     // cookie: {
//     //   httpOnly: true,
//     //   sameSite: "lax",
//     //   secure: false,
//     //   maxAge: 1000 * 60 * 60 * 24 * 7,
//     // },
//     cookie: {
//       httpOnly: true,
//       sameSite: "none",
//       secure: true,
//       maxAge: 1000 * 60 * 60 * 24 * 7,
//     },
//   }),
// );


app.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/barbers", barberRoutes);
app.use("/api/queues", queueRoutes);
app.use("/api/courses", courseRoutes);
app.use("/api/barbers-schedule", barberScheduleRoutes);
app.use("/api/appointments", appointmentsRoutes);
app.use("/api/availability", require("./routes/availability.routes"));
app.use("/api/services", servicesRoutes);
app.use("/api/waitlist", waitlistRoutes);
app.use("/api/verify", verfyRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/admin-devices", adminDeviceRoutes);
app.use("/api/gallery", galleryRoutes);
app.use("/api/customers", customerRoutes);

module.exports = app;
