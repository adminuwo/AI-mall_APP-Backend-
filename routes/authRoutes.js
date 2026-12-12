import express from "express";
import bcrypt from "bcryptjs";
import UserModel from "../models/User.js";
import generateTokenAndSetCookies from "../utils/generateTokenAndSetCookies.js";
import { generateOTP } from "../utils/verifiacitonCode.js";
import { sendVerificationEmail, sendResetPasswordEmail, sendResetPasswordOTPEmail, sendPasswordResetSuccessEmail, welcomeEmail } from "../utils/Email.js";
import {
  buildActiveSessionsList,
  extractDeviceInfo,
  markDeviceLoggedOut,
  recordDeviceAndNotify,
  touchActiveDevice,
} from "../utils/deviceTracking.js";
import crypto from "crypto";
import { OAuth2Client } from "google-auth-library";
import axios from "axios";
import { verifyToken } from "../middleware/authorization.js";


const router = express.Router();

// Test routes
router.get("/", (req, res) => {
  res.send("This is the auth");
});

router.get("/signup", (req, res) => {
  res.send("this is signup");
});

// ====================== SIGNUP =======================
router.post("/signup", async (req, res) => {
  try {
    const { name, password, language } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();

    // Check user exists
    const existingUser = await UserModel.findOne({ email });

    if (existingUser) {
      return res.status(400).json({ error: "User Already Exists With This Email" });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create user as verified and send welcome email
    const newUser = await UserModel.create({
      name,
      email,
      password: hashedPassword,
      isVerified: true,
    });

    await recordDeviceAndNotify(newUser, req, { isSignup: true });

    // Generate token cookie
    const token = generateTokenAndSetCookies(res, newUser._id, newUser.email, newUser.name, newUser.role);

    // Send Welcome email (don't block signup if email fails)
    try {
      await welcomeEmail(newUser.name, newUser.email);
      console.log(`✅ Welcome email sent successfully to ${newUser.email}`);
    } catch (emailError) {
      console.error(`⚠️ Failed to send welcome email to ${newUser.email}:`, emailError);
    }

    res.status(201).json({
      id: newUser._id,
      name: newUser.name,
      email: newUser.email,
      message: "Account created successfully",
      token: token,
    });
  } catch (err) {
    console.error("Signup Error:", err);
    res.status(500).json({ error: "Server error during signup" });
  }
});

// ====================== LOGIN =======================
router.post("/login", async (req, res) => {
  try {
    const { password } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();

    // Find user
    const user = await UserModel.findOne({ email });
    if (!user) {
      return res.status(404).json({
        error: "No account exists with this email.",
      });
    }

    if (user.isBlocked) {
      return res.status(403).json({
        error: "Your account has been blocked. Please contact support.",
      });
    }

    // Compare hashed password
    const isCorrect = await bcrypt.compare(password, user.password);
    if (!isCorrect) {
      return res.status(401).json({ error: "Incorrect password. Please try again." });
    }

    // Generate token
    const token = generateTokenAndSetCookies(res, user._id, user.email, user.name, user.role);

    // Update lastLogin and record device (sends login or new-device alert email)
    user.lastLogin = new Date();
    await recordDeviceAndNotify(user, req);

    res.status(201).json({
      id: user._id,
      name: user.name,
      email: user.email,
      message: "LogIn Successfully",
      token: token,
      role: user.role,
      avatar: user.avatar
    });

  } catch (err) {
    console.error("Login Error:", err.message);
    res.status(500).json({ error: "Server error during login" });
  }
});


// ====================== FORGOT PASSWORD =======================
router.post("/forgot-password", async (req, res) => {
  try {
    const { language } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();
    const user = await UserModel.findOne({ email });

    if (!user) {
      return res.status(404).json({ error: "No account exists with this email." });
    }

    // Generate OTP
    const otp = generateOTP();
    user.resetPasswordOTP = otp;
    user.resetPasswordOTPExpires = Date.now() + 600000; // 10 minutes

    await user.save();

    try {
      await sendResetPasswordOTPEmail(user.email, user.name, otp, language);
      res.status(200).json({ message: "OTP Sent Successfully to your Email" });
    } catch (err) {
      user.resetPasswordOTP = undefined;
      user.resetPasswordOTPExpires = undefined;
      await user.save();
      return res.status(500).json({ error: "Email could not be sent" });
    }

  } catch (err) {
    console.error("Forgot Password Error:", err);
    res.status(500).json({ error: "Server error during forgot password" });
  }
});

// ====================== VERIFY OTP ONLY =======================
router.post("/verify-otp", async (req, res) => {
  try {
    const { otp } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();

    const user = await UserModel.findOne({
      email,
      resetPasswordOTP: otp,
      resetPasswordOTPExpires: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(400).json({ error: "Invalid or expired OTP" });
    }

    res.status(200).json({ message: "OTP Verified Successfully" });

  } catch (err) {
    console.error("Verify OTP Error:", err);
    res.status(500).json({ error: "Server error during OTP verification" });
  }
});

// ====================== VERIFY OTP & RESET PASSWORD =======================
router.post("/verify-reset-otp", async (req, res) => {
  try {
    const { otp, newPassword, language } = req.body;
    const email = String(req.body.email || "").trim().toLowerCase();

    const user = await UserModel.findOne({
      email,
      resetPasswordOTP: otp,
      resetPasswordOTPExpires: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(400).json({ error: "Invalid or expired OTP" });
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);

    // Clear OTP fields
    user.resetPasswordOTP = undefined;
    user.resetPasswordOTPExpires = undefined;

    await user.save();

    // Send confirmation email
    try {
      await sendPasswordResetSuccessEmail(user.email, user.name, language);
    } catch (err) {
      console.error("Failed to send password reset success email:", err);
    }

    res.status(200).json({ message: "Password Reset Successfully" });

  } catch (err) {
    console.error("Verify OTP Reset Error:", err);
    res.status(500).json({ error: "Server error during password reset" });
  }
});

// ====================== RESET PASSWORD =======================
router.post("/reset-password/:token", async (req, res) => {
  try {
    const { password, confirmPassword } = req.body;
    const resetPasswordToken = crypto
      .createHash("sha256")
      .update(req.params.token)
      .digest("hex");

    const user = await UserModel.findOne({
      resetPasswordToken,
      resetPasswordExpires: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(400).json({ error: "Invalid or expired token" });
    }

    // Check if passwords match (optional, can be done in frontend too but good to verify)
    if (password !== confirmPassword) {
      return res.status(400).json({ error: "Passwords do not match" });
    }


    // Hash new password
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(password, salt);

    // Clear reset token fields
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;

    await user.save();

    try {
      await sendPasswordResetSuccessEmail(user.email, user.name);
    } catch (emailErr) {
      console.error("Failed to send password reset success email:", emailErr);
    }

    res.status(200).json({ message: "Password Updated Successfully" });

  } catch (err) {
    console.error("Reset Password Error:", err);
    res.status(500).json({ error: "Server error during reset password" });
  }
});

// ====================== GET ADMIN CONTACT =======================
router.get("/admin-contact", async (req, res) => {
  try {
    // specific admin email logic: "dekho abhi mai admin hu but kalm ko koi or hogqa"
    // Find the first admin user
    const admin = await UserModel.findOne({ role: 'admin' }).select('email name');

    if (admin) {
      res.json({ email: admin.email, name: admin.name });
    } else {
      // Fallback
      res.json({ email: 'admin@aimall.com', name: 'Admin Team' });
    }
  } catch (err) {
    console.error("Fetch Admin Contact Error:", err);
    res.status(500).json({ error: "Failed to fetch admin contact" });
  }
});

// ====================== GOOGLE AUTH =======================

router.post("/google", async (req, res) => {
  try {
    const { token, access_token } = req.body;
    let email, name, picture;

    if (token) {
      const googleClientId = process.env.GOOGLE_CLIENT_ID || "743928421487-11ekdipsot3ai7elrfq6j90t2qiiu37f.apps.googleusercontent.com";
      const audiences = [googleClientId, process.env.GOOGLE_ANDROID_CLIENT_ID].filter(Boolean);
      const client = new OAuth2Client(googleClientId);
      try {
        const ticket = await client.verifyIdToken({
          idToken: token,
          audience: audiences.length > 1 ? audiences : googleClientId,
        });
        const payload = ticket.getPayload();
        email = payload.email;
        name = payload.name;
        picture = payload.picture;
      } catch (idErr) {
        if (!access_token) throw idErr;
      }
    }

    if (!email && access_token) {
      const response = await axios.get(`https://www.googleapis.com/oauth2/v3/userinfo?access_token=${access_token}`);
      email = response.data.email;
      name = response.data.name;
      picture = response.data.picture;
    }

    if (!email) {
      return res.status(400).json({ error: "Missing valid Google token or email" });
    }

    email = String(email).trim().toLowerCase();
    const resolvedName = String(name || "").trim() || email.split("@")[0] || "User";
    let user = await UserModel.findOne({ email });
    const isNewGoogleUser = !user;

    if (!user) {
      user = await UserModel.create({
        name: resolvedName,
        email,
        avatar: picture,
        isVerified: true,
        password: Buffer.from(crypto.randomBytes(16)).toString('hex'), // Random password for Google signup
      });
    } else {
      if (user.isBlocked) {
        return res.status(403).json({ error: "Your account has been blocked. Please contact support." });
      }
      if (picture && (!user.avatar || user.avatar === '/User.jpeg')) {
        user.avatar = picture;
      }
    }

    const authToken = generateTokenAndSetCookies(res, user._id, user.email, user.name, user.role);

    // Update lastLogin & notify user via AISA email
    user.lastLogin = new Date();
    if (isNewGoogleUser) {
      await recordDeviceAndNotify(user, req, { isSignup: true });
      try {
        await welcomeEmail(user.name, user.email);
        console.log(`✅ Google welcome email sent to ${user.email}`);
      } catch (err) {
        console.error("Google welcome email failed:", err);
      }
    } else {
      await recordDeviceAndNotify(user, req);
    }

    res.status(200).json({
      id: user._id,
      name: user.name,
      email: user.email,
      avatar: user.avatar,
      message: "Google Login Successful",
      token: authToken,
      role: user.role
    });

  } catch (err) {
    console.error("Google Auth Error:", err);
    res.status(400).json({ error: "Google Authentication Failed" });
  }
});

// ====================== VERIFY SESSION (/me) =======================
// Important for Persistence: Frontend calls this on app load to check if user is still logged in
router.get("/me", verifyToken, async (req, res) => {
  try {
    const user = await UserModel.findById(req.user.id).select("-password -verificationCode -resetPasswordOTP -resetPasswordOTPExpires -resetPasswordToken -resetPasswordExpires -expoPushTokens -chatLockPinHash");
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    await recordDeviceAndNotify(user, req, { onlyIfNewDevice: true });
    await touchActiveDevice(user, req);
    res.status(200).json(user.toJSON());
  } catch (err) {
    console.error("Session Verification Error:", err);
    res.status(500).json({ error: "Server error during session verification" });
  }
});

// ====================== ACTIVE SESSIONS =======================
router.get("/sessions", verifyToken, async (req, res) => {
  try {
    const user = await UserModel.findById(req.user.id).select("-password");
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    const info = await touchActiveDevice(user, req);
    const currentFingerprint = info?.fingerprint || "";
    const sessions = buildActiveSessionsList(user, currentFingerprint);
    res.status(200).json({ sessions, currentFingerprint });
  } catch (err) {
    console.error("Fetch Active Sessions Error:", err);
    res.status(500).json({ error: "Failed to load active sessions" });
  }
});

router.post("/logout", verifyToken, async (req, res) => {
  try {
    const user = await UserModel.findById(req.user.id);
    const fp =
      String(req.body?.fingerprint || req.headers["x-device-fingerprint"] || "").trim() ||
      extractDeviceInfo(req).fingerprint;

    if (user && fp) {
      await markDeviceLoggedOut(user, fp);
    }

    res.clearCookie("token", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
    });

    return res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (err) {
    console.error("Logout Error:", err);
    return res.status(500).json({ error: "Failed to log out" });
  }
});

router.delete("/sessions/:fingerprint", verifyToken, async (req, res) => {
  try {
    const targetFp = decodeURIComponent(String(req.params.fingerprint || "")).trim();
    if (!targetFp) {
      return res.status(400).json({ error: "Device fingerprint is required" });
    }

    const user = await UserModel.findById(req.user.id).select("-password");
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    await markDeviceLoggedOut(user, targetFp);
    const currentFingerprint = extractDeviceInfo(req).fingerprint;
    const sessions = buildActiveSessionsList(user, currentFingerprint);
    return res.status(200).json({ success: true, sessions, currentFingerprint });
  } catch (err) {
    console.error("Revoke Session Error:", err);
    return res.status(500).json({ error: "Failed to revoke device session" });
  }
});

// ====================== CHANGE PASSWORD (LOGGED-IN USER) =======================
router.post("/change-password", verifyToken, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: "New password must be at least 6 characters" });
    }

    const user = await UserModel.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    if (currentPassword && user.password) {
      const isMatch = await bcrypt.compare(currentPassword, user.password);
      if (!isMatch) {
        return res.status(400).json({ error: "Current password is incorrect" });
      }
    }

    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);
    await user.save();

    try {
      await sendPasswordResetSuccessEmail(user.email, user.name);
    } catch (emailErr) {
      console.error("Failed to send change password email:", emailErr);
    }

    return res.status(200).json({ message: "Password changed successfully" });
  } catch (err) {
    console.error("Change Password Error:", err);
    return res.status(500).json({ error: "Failed to change password" });
  }
});

export default router;


