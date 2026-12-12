import express from 'express';
import mongoose from 'mongoose';
import Feedback from '../models/Feedback.js';
import User from '../models/User.js';
import ChatSession from '../models/ChatSession.js';
import { verifyToken, optionalVerifyToken } from '../middleware/authorization.js';
import { isAdmin } from '../middleware/isAdmin.js';
import { sendFeedbackEmail } from '../utils/Email.js';

const router = express.Router();

// POST /api/feedback
router.post('/', optionalVerifyToken, async (req, res) => {
    try {
        const {
            sessionId,
            messageId,
            type,
            categories,
            details,
            prompt,
            responseText,
            userName,
            userEmail,
        } = req.body;

        // Simple validation
        if (!sessionId || !messageId || !type) {
            return res.status(400).json({ error: 'Missing required fields' });
        }

        const validUserId =
            req.user?.id && mongoose.Types.ObjectId.isValid(req.user.id)
                ? req.user.id
                : null;

        let resolvedName = userName || req.user?.name || '';
        let resolvedEmail = userEmail || req.user?.email || '';
        if (validUserId && (!resolvedName || !resolvedEmail)) {
            const dbUser = await User.findById(validUserId).select('name email');
            if (dbUser) {
                resolvedName = resolvedName || dbUser.name || '';
                resolvedEmail = resolvedEmail || dbUser.email || '';
            }
        }

        let resolvedPrompt = prompt || '';
        let resolvedResponse = responseText || '';
        if ((!resolvedPrompt || !resolvedResponse) && sessionId && sessionId !== 'chat-local') {
            const sessionQuery = validUserId
                ? { sessionId, userId: validUserId }
                : { sessionId, userId: null };
            const session = await ChatSession.findOne(sessionQuery).select('messages');
            if (session?.messages?.length) {
                const idx = session.messages.findIndex(
                    (m) => m.id === messageId || m._id?.toString() === messageId
                );
                if (idx >= 0) {
                    if (!resolvedResponse) {
                        resolvedResponse = session.messages[idx].content || '';
                    }
                    if (!resolvedPrompt) {
                        for (let i = idx - 1; i >= 0; i -= 1) {
                            if (session.messages[i].role === 'user') {
                                resolvedPrompt = session.messages[i].content || '';
                                break;
                            }
                        }
                    }
                }
            }
        }

        const newFeedback = new Feedback({
            userId: validUserId,
            sessionId,
            messageId,
            type,
            categories,
            details
        });

        await newFeedback.save();

        // Send email notification to AI Mall email
        let emailSent = false;
        try {
            const emailRes = await sendFeedbackEmail({
                ...newFeedback.toObject(),
                userName: resolvedName || 'App User',
                userEmail: resolvedEmail || '',
                prompt: resolvedPrompt,
                responseText: resolvedResponse,
            });
            emailSent = Boolean(emailRes);
        } catch (err) {
            console.error('Error sending feedback email:', err);
        }

        res.status(201).json({
            message: 'Feedback submitted successfully',
            feedback: newFeedback,
            emailSent,
        });
    } catch (error) {
        console.error('Error submitting feedback:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/feedback (Admin only)
router.get('/', verifyToken, isAdmin, async (req, res) => {
    try {
        const feedbacks = await Feedback.find().sort({ timestamp: -1 }).limit(50);
        res.json(feedbacks);
    } catch (error) {
        res.status(500).json({ error: 'Error fetching feedback' });
    }
});

export default router;
