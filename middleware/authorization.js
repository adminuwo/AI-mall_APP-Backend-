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

const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'fallback_secret') {
    throw new Error('JWT_SECRET environment variable is missing or insecure');
  }
  return secret;
};

const isDeviceSessionRevoked = (user, decoded, req) => {
  const reqFingerprint = String(req.headers["x-device-fingerprint"] || "").trim();
  if (reqFingerprint && Array.isArray(user.knownDevices)) {
    const deviceEntry = user.knownDevices.find((d) => d.fingerprint === reqFingerprint);
    if (deviceEntry && deviceEntry.isActive === false) {
      const revokedAt = new Date(deviceEntry.loggedOutAt || deviceEntry.lastSeen || 0).getTime();
      const tokenIssuedAt = typeof decoded.iat === "number" ? decoded.iat * 1000 : 0;
      if (!tokenIssuedAt || tokenIssuedAt <= revokedAt) {
        return true;
      }
    }
  }
  return false;
};

export const verifyToken = async (req, res, next) => {
    // Check for token in Auth Header OR Cookies
    let token = req.cookies?.token;
    
    if (!token && req.headers.authorization && req.headers.authorization.startsWith("Bearer ")) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token || token === 'undefined' || token === 'null') {
        return res.status(401).json({ message: "No token provided. Please log in." });
    }

    let secret;
    try {
        secret = getJwtSecret();
    } catch (configError) {
        console.error("[AUTH CONFIG ERROR]", configError.message);
        return res.status(500).json({ message: "Server authentication configuration error" });
    }

    try {
        const decoded = jwt.verify(token, secret);

        // Wait for connection instead of falling back to unverified DB state
        try {
            await waitForMongoConnection();
        } catch (e) {
            console.error("DB not connected in verifyToken:", e.message);
            return res.status(503).json({ message: "Authentication service temporarily unavailable" });
        }

        // Fetch fresh user data from DB to ensure role & block status are up-to-date
        const userId = decoded.id || decoded.userId || decoded._id;
        if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(401).json({ message: "Invalid token subject" });
        }

        const user = await User.findById(userId).select('-password').maxTimeMS(5000);

        if (!user) {
            return res.status(401).json({ message: "User not found" });
        }

        if (user.isBlocked) {
            return res.status(403).json({ message: "Your account has been blocked. Contact support." });
        }

        // Reject tokens belonging to a device session that was explicitly logged out
        if (isDeviceSessionRevoked(user, decoded, req)) {
            return res.status(401).json({ message: "Session has been logged out on this device." });
        }

        // Merge decoded user with fresh DB data (DB takes precedence for id, email, role)
        const userObj = user.toObject();
        req.user = {
            ...decoded,
            ...userObj,
            id: user._id.toString(),
            _id: user._id,
            email: user.email,
            role: user.role,
        };

        next();
    } catch (error) {
        console.error("Token verification failed:", error.message);
        return res.status(401).json({ message: "Invalid or expired token" });
    }
};

export const optionalVerifyToken = async (req, res, next) => {
    let token = req.cookies?.token;

    if (!token && req.headers.authorization && req.headers.authorization.startsWith("Bearer ")) {
        token = req.headers.authorization.split(" ")[1];
    }

    if (!token || token === 'undefined' || token === 'null') {
        req.user = null;
        return next();
    }

    try {
        const secret = getJwtSecret();
        const decoded = jwt.verify(token, secret);
        await waitForMongoConnection();

        const userId = decoded.id || decoded.userId || decoded._id;
        if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
            req.user = null;
            return next();
        }

        const user = await User.findById(userId).select('-password').maxTimeMS(5000);
        if (!user || user.isBlocked || isDeviceSessionRevoked(user, decoded, req)) {
            req.user = null;
            return next();
        }

        const userObj = user.toObject();
        req.user = {
            ...decoded,
            ...userObj,
            id: user._id.toString(),
            _id: user._id,
            email: user.email,
            role: user.role,
        };
    } catch (error) {
        req.user = null;
    }
    next();
};
