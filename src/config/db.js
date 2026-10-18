const mongoose = require("mongoose");

async function connectDB(uri) {
  mongoose.set("strictQuery", true);
  await mongoose.connect(uri, { monitorCommands: true });
  require("../middleware/performance").monitorMongo(mongoose.connection.getClient());
  console.log("MongoDB connected");
}

module.exports = { connectDB };