import express from 'express';
import { createOrder, verifyPayment, getPaymentHistory, getAllTransactionsDebug } from '../controllers/paymentController.js';
import { verifyToken } from '../middleware/authorization.js';
import { isAdmin } from '../middleware/isAdmin.js';

const router = express.Router();

router.post('/create-order', verifyToken, createOrder);
router.post('/verify-payment', verifyToken, verifyPayment);
router.get('/history', verifyToken, getPaymentHistory);
router.get('/debug-all', verifyToken, isAdmin, getAllTransactionsDebug); // Admin only

export default router;
