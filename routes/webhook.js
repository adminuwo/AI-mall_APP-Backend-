import express from "express";
import crypto from "crypto";

const router = express.Router();

router.post("/payment-success", async (req, res) => {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
      console.error("[WEBHOOK SECURITY] RAZORPAY_WEBHOOK_SECRET is not configured");
      return res.status(500).json({ error: "Webhook verification is not configured" });
    }

    const signature = req.headers["x-razorpay-signature"];
    if (!signature || typeof signature !== "string") {
      return res.status(401).json({ error: "Missing webhook signature" });
    }

    const rawBody = typeof req.rawBody === "string" || Buffer.isBuffer(req.rawBody)
      ? req.rawBody
      : JSON.stringify(req.body || {});

    const expectedSignature = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest("hex");

    const sigBuffer = Buffer.from(signature, "utf8");
    const expectedBuffer = Buffer.from(expectedSignature, "utf8");
    if (
      sigBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(sigBuffer, expectedBuffer)
    ) {
      console.warn("[WEBHOOK SECURITY] Invalid Razorpay webhook signature rejected");
      return res.status(401).json({ error: "Invalid webhook signature" });
    }

    const paymentService = await import("../services/paymentService.js");
    if (typeof paymentService.handlePaymentSuccess === "function") {
      await paymentService.handlePaymentSuccess(req.body);
    }
    res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Webhook processing failed" });
  }
});

export default router;
