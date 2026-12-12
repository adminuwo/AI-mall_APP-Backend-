import express from "express";
const router = express.Router();

import agentModel from "../models/Agents.js";
import { verifyToken } from "../middleware/authorization.js";
import { isAdmin } from "../middleware/isAdmin.js";


// Get all agents
router.get('/', verifyToken, async (req, res) => {
  try {
    const agents = await agentModel.find({ isDeleted: { $ne: true } }).sort({ createdAt: -1 });
    res.json(agents);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch agents' });
  }
});

// Create a new agent (Admin only)
router.post('/', verifyToken, isAdmin, async (req, res) => {
  try {
    const { agentName, description, category, avatar, url, playStoreUrl, appStoreUrl } = req.body;
    const newAgent = new agentModel({
      agentName,
      description,
      category,
      avatar,
      url,
      owner: req.user.id,
      playStoreUrl: String(playStoreUrl || '').trim(),
      appStoreUrl: String(appStoreUrl || '').trim()
    });
    const savedAgent = await newAgent.save();
    res.status(201).json(savedAgent);
  } catch (err) {
    res.status(400).json({ error: 'Failed to create agent' });
  }
});


router.get('/:id', verifyToken, async (req, res) => {
  try {
    const agent = await agentModel.findById(req.params.id);
    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }
    res.json(agent);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch agent' });
  }
});

// Delete an agent (Admin only)
router.delete('/:id', verifyToken, isAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await agentModel.findByIdAndDelete(id);
    res.json({ message: 'Agent deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete agent' });
  }
});

export default router;
