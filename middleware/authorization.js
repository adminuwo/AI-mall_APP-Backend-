import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";

const waitForMongoConnection = async (timeoutMs = 5000) => {
  if (mongoose.connection.readyState === 1) return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('MongoDB connection timed out'));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timeout);
      mongoose.connection.off('connected', handleConnected);
      mongoose.connection.off('error', handleError);
    };
    const handleConnected = () => { cleanup(); resolve(); };
    const handleError = (error) => { cleanup(); reject(error); };
    mongoose.connection.once('connected', handleConnected);
    mongoose.connection.once('error', handleError);
  });
};

export const verifyToken = async (req, res, next) => {
    // Check for token in Auth Header OR Cookies
    let token = req.cookies?.token;
    
    if (!token && req.headers.authorization) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token) {
        return res.status(401).json({ message: "No token provided. Please log in." });
    }

    try {
        const secret = process.env.JWT_SECRET || 'fallback_secret';
        const decoded = jwt.verify(token, secret);

        // Wait for connection to avoid bufferCommands=false crash
        try {
            await waitForMongoConnection();
        } catch (e) {
            console.warn("DB not connected in verifyToken, using JWT payload:", e.message);
            req.user = decoded;
            return next();
        }

        // Fetch fresh user data from DB to ensure role is up-to-date
        const user = await User.findById(decoded.id || decoded.userId || decoded._id).select('-password').maxTimeMS(5000);

        if (!user) {
            return res.status(401).json({ message: "User not found" });
        }

        // Reject tokens belonging to a device session that was explicitly logged out
        const reqFingerprint = String(req.headers["x-device-fingerprint"] || "").trim();
        if (reqFingerprint && Array.isArray(user.knownDevices)) {
            const deviceEntry = user.knownDevices.find((d) => d.fingerprint === reqFingerprint);
            if (deviceEntry && deviceEntry.isActive === false) {
                const revokedAt = new Date(deviceEntry.loggedOutAt || deviceEntry.lastSeen || 0).getTime();
                const tokenIssuedAt = typeof decoded.iat === "number" ? decoded.iat * 1000 : 0;
                if (!tokenIssuedAt || tokenIssuedAt <= revokedAt) {
                    return res.status(401).json({ message: "Session has been logged out on this device." });
                }
            }
        }

        // Merge decoded user with fresh DB data (DB takes precedence for role)
        req.user = { ...decoded, ...user.toObject(), role: user.role };
        console.log(`[AUTH DEBUG] Token verified for: ${req.user.email} (Role: ${req.user.role})`);

        next();
    } catch (error) {
        console.error("Token verification failed:", error.message);
        return res.status(401).json({ message: "Invalid or expired token" });
    }
};

export const optionalVerifyToken = (req, res, next) => {
    let token = req.cookies?.token;

    if (!token && req.headers.authorization) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token || token === 'undefined' || token === 'null') {
        req.user = null;
        return next();
    }

    try {
        const secret = process.env.JWT_SECRET || 'fallback_secret';
        const decoded = jwt.verify(token, secret);
        req.user = decoded;
    } catch (error) {
        req.user = null;
    }
    next();
};
