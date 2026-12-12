import express from 'express';
import * as knowledgeController from '../controllers/knowledge.controller.js';
import uploadMiddleware from '../middlewares/upload.middleware.js';
import { verifyToken } from '../../middleware/authorization.js';
import { isAdmin } from '../../middleware/isAdmin.js';

const router = express.Router();

router.post('/upload', verifyToken, isAdmin, uploadMiddleware, knowledgeController.uploadDocument);
router.get('/documents', verifyToken, knowledgeController.getDocuments);
router.delete('/:id', verifyToken, isAdmin, knowledgeController.deleteDocument);

export default router;
