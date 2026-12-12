import express from 'express';
import SupportTicket from '../models/SupportTicket.js';
import User from '../models/User.js';
import { sendContactAdminEmail, sendSupportTicketEmail } from '../utils/Email.js';
import { verifyToken, optionalVerifyToken } from '../middleware/authorization.js';
import { isAdmin, isAdminUser } from '../middleware/isAdmin.js';

const router = express.Router();

router.post('/', optionalVerifyToken, async (req, res) => {
    try {
        const { email, senderName, issueType, message, subject } = req.body;
        const authenticatedUserId = req.user?.id || null;

        if (!email || !issueType || !message) {
            return res.status(400).json({ error: 'Missing required fields' });
        }

        const newTicket = new SupportTicket({
            email: req.user?.email || email,
            senderName: senderName || req.user?.name || 'Guest User',
            issueType,
            message,
            subject: subject || 'No Subject',
            userId: authenticatedUserId
        });

        await newTicket.save();

        // Forward every submitted support ticket to ai.mall@uwo24.com
        try {
            let resolvedName = senderName || req.user?.name;
            if (!resolvedName && authenticatedUserId) {
                const senderUser = await User.findById(authenticatedUserId).select('name');
                if (senderUser?.name) resolvedName = senderUser.name;
            }
            await sendSupportTicketEmail({
                ticketId: newTicket._id,
                email: newTicket.email,
                senderName: resolvedName || 'App User',
                issueType,
                subject: subject || issueType,
                message,
            });
        } catch (emailErr) {
            console.error("Failed to send support ticket email:", emailErr);
        }

        // If it's an Admin Support Request from an authenticated user, also notify vendor-contact channel
        if (issueType === 'AdminSupport' && authenticatedUserId) {
            try {
                const vendor = await User.findById(authenticatedUserId).select('name');
                const vendorName = vendor ? vendor.name : (senderName || 'Vendor');

                await sendContactAdminEmail({
                    name: vendorName,
                    email: newTicket.email,
                    subject: subject || issueType,
                    message,
                });
            } catch (emailErr) {
                console.error("Failed to trigger admin email:", emailErr);
            }
        }

        res.status(201).json({ message: 'Support ticket created successfully', ticket: newTicket });
    } catch (error) {
        console.error('Error creating support ticket:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// Reply to a ticket (Authenticated ticket owner or Admin only)
router.post('/:id/reply', verifyToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { message } = req.body;

        if (!message) {
            return res.status(400).json({ message: 'Message is required' });
        }

        const ticket = await SupportTicket.findById(id);
        if (!ticket) {
            return res.status(404).json({ message: 'Ticket not found' });
        }

        const adminRequest = isAdminUser(req.user);
        const isTicketOwner = ticket.userId && String(ticket.userId) === String(req.user.id);

        if (!adminRequest && !isTicketOwner) {
            return res.status(403).json({ message: 'Access denied to this support ticket' });
        }

        const actualSender = adminRequest ? 'admin' : 'user';
        const actualSenderId = req.user.id;

        ticket.replies.push({
            sender: actualSender,
            message,
            senderId: actualSenderId,
            createdAt: new Date()
        });

        ticket.updatedAt = new Date();

        // Auto-update status based on verified sender role
        if (actualSender === 'admin' && ticket.status === 'open') {
            ticket.status = 'in_progress';
        } else if (actualSender === 'user' && ticket.status === 'resolved') {
            ticket.status = 'in_progress'; // Re-open if user replies
        }

        await ticket.save();

        // Notify User if Admin replied
        if (actualSender === 'admin' && ticket.userId) {
            const Notification = (await import('../models/Notification.js')).default;
            await Notification.create({
                userId: ticket.userId,
                title: 'Support Ticket Update',
                message: `New Reply: Admin has replied to your ticket '${ticket.subject || 'Support Request'}'.`,
                type: 'info',
                role: 'user',
                targetId: ticket._id
            });
        }

        res.json(ticket);
    } catch (error) {
        console.error("Error adding reply:", error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Get tickets for a user (Authenticated owner or Admin only)
router.get('/user/:userId', verifyToken, async (req, res) => {
    try {
        const { userId } = req.params;
        const { type } = req.query;

        if (!isAdminUser(req.user) && String(req.user.id) !== String(userId)) {
            return res.status(403).json({ error: 'Access denied' });
        }

        const query = { userId };
        if (type) {
            query.issueType = type;
        }

        const tickets = await SupportTicket.find(query).sort({ createdAt: -1 });
        res.json(tickets);
    } catch (error) {
        console.error('Error fetching user tickets:', error);
        res.status(500).json({ error: 'Failed to fetch tickets' });
    }
});

// Admin: Get all tickets
router.get('/admin/all', verifyToken, isAdmin, async (req, res) => {
    try {
        const tickets = await SupportTicket.find().sort({ createdAt: -1 });
        res.json(tickets);
    } catch (error) {
        console.error('Error fetching all tickets:', error);
        res.status(500).json({ error: 'Failed to fetch tickets' });
    }
});

export default router;
