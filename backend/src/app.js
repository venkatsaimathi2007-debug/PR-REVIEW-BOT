import express from "express";
import healthRoutes from "./routes/health.routes.js";
import webhookRoutes from "./routes/webhook.routes.js";
import logger from "./middleware/logger.middleware.js";

const app = express();

app.use(logger);

app.use("/health", healthRoutes);
app.use("/webhooks", webhookRoutes);

export default app;
