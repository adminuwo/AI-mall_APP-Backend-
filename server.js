import dns from "dns";
dns.setServers(["8.8.8.8", "8.8.4.4"]); // Force Google DNS to fix IPv6 SRV ECONNREFUSED issues

import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import connectDB from "./config/db.js";
import { PORT } from "./config/env.js";

// Route imports
import chatRoutes from "./routes/chatRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import agentRoutes from "./routes/agentRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import emailVatifiation from "./routes/emailVerification.js"
import vendorOnboardingRoutes from "./routes/vendorOnboardingRoutes.js";
import messageRoutes from "./routes/messageRoutes.js";
import dashboardMessageRoutes from "./routes/dashboardMessageRoutes.js";
import userRoute from './routes/user.js'
import reportRoutes from './routes/reportRoutes.js';
import pdfRoutes from './routes/pdfRoutes.js';
import aibizRoutes from './routes/aibizRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import revenueRoutes from './routes/revenueRoutes.js';
import supportRoutes from './routes/supportRoutes.js';
import supportChatRoutes from './routes/supportChatRoutes.js';
import vendorChatRoutes from './routes/vendorChatRoutes.js';
import aibaseApp from './aibase_module/app.js';
import { dynamicRateLimiter } from "./middleware/dynamicRateLimiter.js";
import imageRoutes from "./routes/imageRoutes.js";
import videoRoutes from "./routes/videoRoutes.js";
import voiceRoutes from "./routes/voiceRoutes.js";
import feedbackRoutes from "./routes/feedbackRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import reminderRoutes from "./routes/reminderRoutes.js";
import personalTaskRoutes from "./routes/personalTaskRoutes.js";
import ssoRoutes from "./routes/ssoRoutes.js";
import adminSheetRoutes from "./routes/adminSheetRoutes.js";
import { verifyToken } from "./middleware/authorization.js";
import Agent from "./models/Agents.js";
import { normalizeCategory } from "./utils/category.js";

const app = express();

// Trust proxy is required for Cloud Run / Load Balancers to get correct IP
app.set('trust proxy', 1);

const redactUrlForLog = (rawUrl = '') =>
  String(rawUrl)
    .replace(/(\/reset-password\/)[^/?#]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|sso_token|access_token|uwo_token|api_key|key|secret|otp|code|password)=)[^&#]*/gi, '$1[REDACTED]');

// Log every request to the server (with sensitive tokens redacted)
app.use((req, res, next) => {
  console.log(`[GLOBAL DEBUG] ${req.method} ${redactUrlForLog(req.originalUrl)}`);
  next();
});

// Middleware
const cleanFrontendHost = process.env.FRONTEND_URL
  ? process.env.FRONTEND_URL.replace(/^https?:\/\//, '').replace(/\/+$/, '')
  : null;

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174", // AISA dev port
  "https://aimall-743928421487.asia-south1.run.app",
  "https://aimall24.com",
  "https://www.aimall24.com",
  "https://aisa24.com",    // AISA prod — for SSO handoffs
  "https://www.aisa24.com",
  "https://uwo24.com",
  "https://www.uwo24.com",
  "http://localhost:8081",
  "http://localhost:8082",
  cleanFrontendHost ? `https://${cleanFrontendHost}` : null,
  cleanFrontendHost ? `https://www.${cleanFrontendHost}` : null,
].filter(Boolean);

console.log("📡 Allowed CORS Origins:", allowedOrigins);

app.use(cors({
  origin: (origin, callback) => {
    // Allow server-to-server/mobile (no origin), localhost/127.0.0.1 dev ports, allowed origins, or Azure Container Apps domain
    if (
      !origin ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
      allowedOrigins.some(ao => origin.startsWith(ao)) ||
      /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.[a-z0-9-]+\.azurecontainerapps\.io$/i.test(origin)
    ) {
      callback(null, true);
    } else {
      console.warn(`Blocked origin by CORS: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Device-Fingerprint", "X-Device-Label"]
}));
app.use(cookieParser())
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Basic Routes
app.get("/ping-top", (req, res) => {
  res.send("Top ping works");
})

app.get("/", (req, res) => {
  res.send("All working")
})

app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok", service: "aimall-backend" });
});

// Log all /api requests
app.use('/api', (req, res, next) => {
  console.log(`[API DEBUG] ${req.method} ${redactUrlForLog(req.url)}`);
  next();
});

// Rate Limiter
app.use('/api', dynamicRateLimiter);

// Mount Routes
app.use('/api/aibase', aibaseApp);
app.use('/api/user', userRoute);
app.use('/api/chat', chatRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/agents', agentRoutes);
app.use("/api/email_varification", emailVatifiation);
app.use('/api/vendor', vendorOnboardingRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api', dashboardRoutes);
app.use('/api/pdf', pdfRoutes);
app.use('/api/aibiz', aibizRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/revenue', revenueRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/support-chat', supportChatRoutes);
app.use('/api/vendor-chat', vendorChatRoutes);
app.use('/api/image', imageRoutes);
app.use('/api/video', videoRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/reminders', reminderRoutes);
app.use('/api/personal-assistant', personalTaskRoutes);
app.use('/api/auth/sso', ssoRoutes); // SSO generate + handoff endpoints
app.use('/api/admin/sheet', verifyToken, (req, res, next) => {
  const adminEmails = [
    process.env.ADMIN_EMAIL,
    ...(process.env.ADMIN_EMAILS || '').split(','),
    'admin@uwo24.com',
    'aditilakhera0@gmail.com',
    'admin@aimall.com'
  ].map(email => email?.trim().toLowerCase()).filter(Boolean);
  
  const role = req.user?.role?.toLowerCase?.();
  const isAdmin = role === 'admin' || adminEmails.includes(req.user?.email?.toLowerCase?.());
  
  if (!isAdmin) {
    return res.status(403).json({ success: false, error: 'Access denied. Admins only.' });
  }
  next();
}, adminSheetRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
  const statusCode = err.statusCode || (err.name === 'MulterError' ? 400 : 500);
  const message = err.name === 'MulterError' && err.code === 'LIMIT_FILE_SIZE'
    ? 'Avatar file must be 2MB or smaller'
    : err.message || 'Something went wrong!';

  console.error(err.stack || err);
  res.status(statusCode).json({
    success: false,
    error: message,
    ...(err.details ? { details: err.details } : {})
  });
});

// Start Server Function
const startServer = async () => {
  try {
    console.log("Starting server initialization...");
    console.log("Starting Express server immediately for Cloud Run...");

    // Start listening on port FIRST to satisfy Cloud Run startup probe
    const server = app.listen(PORT, () => {
      console.log(`✅ AI Mall Backend running on port ${PORT}`);
      console.log(`📡 CORS enabled for localhost ports`);
    });

    // Attempt DB connection in background
    connectDB().then(async () => {
      console.log("Database connection successful.");
      try {
        console.log("Running automatic agent source migration...");
        const gsRes = await Agent.updateMany(
          { source: { $in: ["GS", "google_sheet"] } },
          { $set: { source: "google_sheet" } }
        );
        console.log(`Updated ${gsRes.modifiedCount} agents from GS to google_sheet.`);

        const manualRes = await Agent.updateMany(
          { source: { $nin: ["google_sheet"] } },
          { $set: { source: "manual" } }
        );
        console.log(`Updated ${manualRes.modifiedCount} undefined/old agents to manual.`);

        console.log("Running automatic category normalization migration...");
        const allAgents = await Agent.find({}).lean();
        let migratedCount = 0;
        for (const agent of allAgents) {
          const name = agent.agentName || agent.name || '';
          if (agent.source === 'google_sheet' && /Ai CashFlow|Ai Builder|Ai Creatives/i.test(name)) {
            if (agent.category !== 'Upcoming') {
              await Agent.updateOne({ _id: agent._id }, { $set: { category: 'Upcoming' } });
              migratedCount++;
              continue;
            }
          }

          const currentCat = agent.category;
          const normalized = normalizeCategory(currentCat);
          if (currentCat !== normalized) {
            await Agent.updateOne({ _id: agent._id }, { $set: { category: normalized } });
            migratedCount++;
          }
        }
        console.log(`Successfully migrated/normalized categories for ${migratedCount} agents.`);
      } catch (migErr) {
        console.error("Failed to run startup migrations:", migErr);
      }
    }).catch((dbErr) => {
      console.warn("⚠️  MongoDB connection failed. Server running without database:");
      console.warn(dbErr.message);
      console.warn("Some features requiring database may not work properly.");
    });

  } catch (err) {
    // Only catch truly fatal express errors here
    console.error("CRITICAL: Unexpected error during server startup:");
    console.error(err);
    // If we can't listen, Cloud Run will kill us anyway.
  }
};

startServer();
