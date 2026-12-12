import express from 'express';
import multer from 'multer';
import { synthesizeSpeech, synthesizeFile, transcribeAudio } from '../controllers/voiceController.js';
import { verifyToken } from '../middleware/authorization.js';

const router = express.Router();
const audioUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
});

router.post('/synthesize', verifyToken, synthesizeSpeech);
router.post('/synthesize-file', verifyToken, synthesizeFile);
router.post('/transcribe', verifyToken, audioUpload.single('audio'), transcribeAudio);

export default router;
