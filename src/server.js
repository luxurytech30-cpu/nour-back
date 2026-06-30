const app = require("./app");
const http = require("http");
const { connectDB } = require("./config/db");
const { startReportScheduler } = require("./utils/reportScheduler");
const { initializeRealtime } = require("./utils/realtime");
const {
  startCustomerReminderScheduler,
} = require("./utils/customerReminderScheduler");

const port = process.env.PORT || 5000;
const server = http.createServer(app);
initializeRealtime(server);

(async () => {
  await connectDB(process.env.MONGO_URI);

  server.listen(port, async () => {
    console.log(`Server running on ${port}`);
    await startReportScheduler();
    startCustomerReminderScheduler();
  });
})();
