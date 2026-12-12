import express from "express"
import sharp from "sharp"
import userModel from "../models/User.js"
import { verifyToken } from "../middleware/authorization.js"
import { isAdmin } from "../middleware/isAdmin.js"
import Transaction from "../models/Transaction.js"
import Agent from "../models/Agents.js"
import { sendAccountDeletedEmail } from "../utils/Email.js"
import { upload, uploadToCloudinary } from "../services/cloudinary.service.js"

const route = express.Router()

const USER_SAFE_SELECT = '-password -verificationCode -resetPasswordOTP -resetPasswordOTPExpires -resetPasswordToken -resetPasswordExpires -expoPushTokens -knownDevices -chatLockPinHash';

route.get("/", verifyToken, async (req, res) => {
    try {

        const userId = req.user.id
        const user = await userModel.findById(userId).select(USER_SAFE_SELECT)
        res.status(200).json(user)
    } catch (error) {
        res.status(500).json({ msg: "Something went wrong" })
    }
})

// Support /notifications path used by PersonalizationContext
route.get("/notifications", verifyToken, async (req, res) => {
    try {
        const Notification = (await import('../models/Notification.js')).default;
        const notifications = await Notification.find({ userId: req.user.id })
            .sort({ createdAt: -1 })
            .limit(20);
        res.json(notifications);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

route.delete("/notifications", verifyToken, async (req, res) => {
    try {
        const Notification = (await import('../models/Notification.js')).default;
        await Notification.deleteMany({ userId: req.user.id });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

route.delete("/notifications/:id", verifyToken, async (req, res) => {
    try {
        const Notification = (await import('../models/Notification.js')).default;
        await Notification.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Register / unregister device Expo push token for background heads-up notifications
route.post("/push-token", verifyToken, async (req, res) => {
    try {
        const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        if (!token) {
            return res.status(400).json({ error: "Push token is required" });
        }
        await userModel.findByIdAndUpdate(req.user.id, {
            $addToSet: { expoPushTokens: token },
        });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

route.delete("/push-token", verifyToken, async (req, res) => {
    try {
        const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        if (token) {
            await userModel.findByIdAndUpdate(req.user.id, {
                $pull: { expoPushTokens: token },
            });
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Personalization endpoints (plural used by new frontend context)
route.put("/personalizations", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { personalizations } = req.body;

        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ error: "User not found" });

        // Deep merge or overwrite
        user.personalizations = { ...(user.personalizations || {}), ...personalizations };
        user.markModified('personalizations');
        await user.save();

        res.json({ success: true, personalizations: user.personalizations });
    } catch (err) {
        console.error('[SYNC PERSONALIZATION ERROR]', err);
        res.status(500).json({ error: "Failed to sync settings" });
    }
});

// Alias for singular if any old code uses it
route.put("/personalization", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { personalization } = req.body;

        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ error: "User not found" });

        user.personalizations = { ...(user.personalizations || {}), personalization };
        user.markModified('personalizations');
        await user.save();

        res.json({ success: true, personalizations: user.personalizations });
    } catch (err) {
        res.status(500).json({ error: "Failed to sync settings" });
    }
});

route.post("/personalizations/reset", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ error: "User not found" });

        user.personalizations = {};
        user.markModified('personalizations');
        await user.save();

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: "Failed to reset settings" });
    }
});

route.post("/upload", verifyToken, upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: "No file uploaded" });
        }

        const result = await uploadToCloudinary(req.file.buffer, {
            folder: 'avatars',
            public_id: `avatar_${req.user.id}_${Date.now()}`
        });

        res.json({ url: result.secure_url });
    } catch (error) {
        console.error('[UPLOAD ERROR]', error);
        res.status(500).json({ error: "Failed to upload image" });
    }
});

// GET /profile
route.get("/profile", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const user = await userModel.findById(userId).select(USER_SAFE_SELECT);
        res.status(200).json(user);
    } catch (error) {
        res.status(500).json({ msg: "Something went wrong" });
    }
});

// PUT /profile
route.put("/profile", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { settings, notifications, name, email, avatar, bio, description, companyName, companyType } = req.body;

        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ msg: "User not found" });

        if (name) user.name = name;
        if (email) user.email = email;
        if (avatar !== undefined) user.avatar = avatar;
        if (bio !== undefined) user.bio = bio;
        if (description !== undefined) user.description = description;
        if (companyName) user.companyName = companyName;
        if (companyType) user.companyType = companyType;

        if (!user.profile) user.profile = {};

        if (settings) {
            user.profile.settings = { ...user.profile.settings, ...settings };
        }
        if (notifications) {
            user.profile.notifications = { ...user.profile.notifications, ...notifications };
        }

        await user.save();
        const safeUser = await userModel.findById(userId).select(USER_SAFE_SELECT);
        res.status(200).json(safeUser);
    } catch (error) {
        console.log(error);
        res.status(500).json({ msg: "Something went wrong" });
    }
});

// POST /api/user/avatar - Compress avatar with sharp, upload to Cloudinary (with data-URI fallback)
route.post("/avatar", verifyToken, async (req, res) => {
    try {
        const { imageBase64 } = req.body;
        if (!imageBase64) {
            return res.status(400).json({ error: "imageBase64 is required" });
        }

        const cleanB64 = String(imageBase64).replace(/^data:[^;]+;base64,/, '');
        const rawBuffer = Buffer.from(cleanB64, 'base64');

        // Resize & compress to a small 256x256 WebP (~10-25 KB) for fast upload
        const optimizedBuffer = await sharp(rawBuffer)
            .rotate()
            .resize(256, 256, { fit: 'cover' })
            .webp({ quality: 80 })
            .toBuffer();

        let avatarUrl = '';
        try {
            const uploadResult = await uploadToCloudinary(optimizedBuffer, {
                folder: 'user_avatars',
                public_id: `avatar_${req.user.id}_${Date.now()}`,
            });
            avatarUrl = uploadResult.secure_url;
        } catch (cloudErr) {
            console.warn('[AVATAR UPLOAD] Cloudinary failed, saving optimized data URI:', cloudErr?.message || cloudErr);
            avatarUrl = `data:image/webp;base64,${optimizedBuffer.toString('base64')}`;
        }

        const user = await userModel.findByIdAndUpdate(
            req.user.id,
            { avatar: avatarUrl },
            { new: true }
        ).select(USER_SAFE_SELECT);

        if (!user) return res.status(404).json({ error: "User not found" });

        return res.status(200).json({ avatar: user.avatar, user });
    } catch (error) {
        console.error('[AVATAR UPLOAD ERROR]', error);
        return res.status(500).json({ error: "Failed to upload profile photo" });
    }
});

route.put("/", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const { name } = req.body;

        if (!name) {
            return res.status(400).json({ msg: "Name is required" });
        }

        const updatedUser = await userModel.findByIdAndUpdate(
            userId,
            { name },
            { new: true } // Return the updated document
        ).select(USER_SAFE_SELECT);

        res.status(200).json(updatedUser);
    } catch (error) {
        console.error("Error updating user:", error);
        res.status(500).json({ msg: "Something went wrong" });
    }
})

// GET /api/user/all - Admin only, fetch all users with details
route.get("/all", verifyToken, isAdmin, async (req, res) => {
    try {
        // Simple admin check (in production use middleware)
        // Assuming verifyToken attaches user info but maybe not role? 
        // We'll trust the request or fetch the user to check role if strictly needed.
        // For now, let's fetch all users.

        const users = await userModel.find({})
            .select('-password');

        // Fetch all agents to check ownership (Created Agents)
        const allAgents = await Agent.find({}).select('agentName pricing owner status category');

        // Map agents to their owners
        const agentOwnerMap = {};
        const orphanedAgents = [];

        allAgents.forEach(agent => {
            if (agent.owner) {
                const ownerId = agent.owner.toString();
                if (!agentOwnerMap[ownerId]) agentOwnerMap[ownerId] = [];
                agentOwnerMap[ownerId].push(agent);
            } else {
                orphanedAgents.push(agent);
            }
        });

        // Fetch all transactions to map spend
        // Optimization: Aggregate all transactions by userId
        const transactions = await Transaction.aggregate([
            { $match: { status: 'Success' } },
            { $group: { _id: "$userId", totalSpent: { $sum: "$amount" } } }
        ]);

        const spendMap = transactions.reduce((acc, curr) => {
            if (curr._id) {
                acc[curr._id.toString()] = curr.totalSpent;
            }
            return acc;
        }, {});

        const usersWithDetails = users.map(user => {
            let userAgents = agentOwnerMap[user._id.toString()] || [];

            // Assign orphaned agents to the main admin
            if (user.role === 'admin' || user.email === 'admin@uwo24.com') {
                userAgents = [...userAgents, ...orphanedAgents];
            }

            return {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                status: user.isVerified ? 'Active' : 'Pending',
                agents: userAgents,
                avatar: user.avatar,
                spent: spendMap[user._id.toString()] || 0
            };
        });

        res.json(usersWithDetails);

    } catch (error) {
        console.error('[FETCH ALL USERS ERROR]', error);
        res.status(500).json({ error: "Failed to fetch users" });
    }
});

// PUT /api/user/:id/block - Admin only, block/unblock user
route.put("/:id/block", verifyToken, isAdmin, async (req, res) => {
    try {
        const userId = req.params.id;
        const { isBlocked } = req.body; // Expect boolean or toggle if not provided? Best to be explicit.

        // Find and update
        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ error: "User not found" });

        // Prevent blocking self or other admins? optional
        if (user.role === 'admin') {
            return res.status(403).json({ error: "Cannot block admins" });
        }

        user.isBlocked = isBlocked;
        await user.save();

        res.json({
            message: `User ${isBlocked ? 'blocked' : 'unblocked'} successfully`,
            user: { id: user._id, isBlocked: user.isBlocked }
        });

    } catch (err) {
        console.error('[BLOCK USER ERROR]', err);
        res.status(500).json({ error: "Failed to update user status" });
    }
});

// DELETE /api/user/me - Authenticated user deletes their own account
route.delete("/me", verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ error: "User not found" });

        const userEmail = user.email;
        const userName = user.name;

        const ChatSession = (await import('../models/ChatSession.js')).default;
        await ChatSession.deleteMany({ userId });
        await userModel.findByIdAndDelete(userId);

        if (userEmail) {
            void sendAccountDeletedEmail(userEmail, userName).catch((emailErr) =>
                console.error('[DELETE SELF ACCOUNT EMAIL ERROR]', emailErr)
            );
        }

        return res.status(200).json({ message: "Account deleted successfully" });
    } catch (err) {
        console.error('[DELETE SELF ACCOUNT ERROR]', err);
        return res.status(500).json({ error: "Failed to delete account" });
    }
});

// DELETE /api/user/:id - Admin only, delete user
route.delete("/:id", verifyToken, isAdmin, async (req, res) => {
    try {
        const userId = req.params.id;

        const user = await userModel.findById(userId);
        if (!user) return res.status(404).json({ error: "User not found" });

        // Prevent deleting self
        if (userId === req.user.id) {
            return res.status(403).json({ error: "Cannot delete yourself" });
        }

        const userEmail = user.email;
        const userName = user.name;

        await userModel.findByIdAndDelete(userId);

        if (userEmail) {
            void sendAccountDeletedEmail(userEmail, userName).catch((emailErr) =>
                console.error('[DELETE USER EMAIL ERROR]', emailErr)
            );
        }

        res.json({ message: "User deleted successfully", id: userId });

    } catch (err) {
        console.error('[DELETE USER ERROR]', err);
        res.status(500).json({ error: "Failed to delete user" });
    }
});

// GET /api/user/admins - Admin only, fetch all admins with stats
route.get("/admins", verifyToken, isAdmin, async (req, res) => {
    try {
        const admins = await userModel.find({ role: 'admin' }).select('-password');

        const adminsWithStats = await Promise.all(admins.map(async (admin) => {
            const agentCount = await Agent.countDocuments({ owner: admin._id });
            return {
                id: admin._id,
                name: admin.name,
                email: admin.email,
                avatar: admin.avatar,
                lastLogin: admin.lastLogin,
                agentCount: agentCount
            };
        }));

        res.json(adminsWithStats);
    } catch (error) {
        console.error('[FETCH ALL ADMINS ERROR]', error);
        res.status(500).json({ error: "Failed to fetch admins" });
    }
});

export default route