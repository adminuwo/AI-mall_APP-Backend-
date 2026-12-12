import express from 'express';
import DashboardMessage from '../models/DashboardMessage.js';
import { verifyToken } from '../middleware/authorization.js';
import { isAdminUser } from '../middleware/isAdmin.js';

const router = express.Router();

// @desc    Store a message log (Admin -> Vendor or Vendor -> Admin)
// @route   POST /api/dashboard-messages
// @access  Protected
router.post('/', verifyToken, async (req, res) => {
    try {
        const { recipientType, recipientId, subject, message } = req.body;
        const adminCaller = isAdminUser(req.user);

        const newMessage = await DashboardMessage.create({
            senderType: adminCaller ? 'Admin' : 'Vendor',
            senderId: req.user.id,
            recipientType: adminCaller ? (recipientType || 'Vendor') : 'Admin',
            recipientId: recipientId || null,
            subject,
            message,
            metaData: {
                senderName: req.user.name,
                senderEmail: req.user.email
            }
        });

        res.status(201).json({ success: true, data: newMessage });
    } catch (error) {
        console.error('Error creating dashboard message:', error);
        res.status(500).json({ success: false, error: 'Failed to log message' });
    }
});

// @desc    Get messages for a specific vendor (received from Admin)
// @route   GET /api/dashboard-messages/vendor/:vendorId
// @access  Protected (Vendor owner or Admin)
router.get('/vendor/:vendorId', verifyToken, async (req, res) => {
    try {
        const { vendorId } = req.params;
        if (!isAdminUser(req.user) && String(req.user.id) !== String(vendorId)) {
            return res.status(403).json({ success: false, error: 'Access denied' });
        }

        const messages = await DashboardMessage.find({
            recipientType: 'Vendor',
            recipientId: vendorId
        }).sort({ createdAt: -1 });

        res.json({ success: true, data: messages });
    } catch (error) {
        console.error('Error fetching vendor messages:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch messages' });
    }
});

export default router;
