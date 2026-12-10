import Agent from '../models/Agents.js';
import Notification from '../models/Notification.js';
import User from '../models/User.js';
import { getAvatarForResponse, uploadAgentAvatar } from '../services/avatarService.js';
import AppError from '../utils/AppError.js';
import asyncHandler from '../utils/asyncHandler.js';
import { createSlug } from '../utils/slug.js';
import { normalizeCategory } from '../utils/category.js';

const parseMaybeJson = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;

  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const getAuthenticatedUserId = (req) => {
  const userId = req.user?._id || req.user?.id || req.user?.userId;
  if (!userId) {
    throw new AppError('Authenticated user id is missing', 401);
  }

  return userId.toString();
};

const isAdminUser = (req) => {
  const adminEmails = [
    process.env.ADMIN_EMAIL,
    ...(process.env.ADMIN_EMAILS || '').split(','),
    'admin@uwo24.com',
    'aditilakhera0@gmail.com'
  ]
    .map((email) => email?.trim().toLowerCase())
    .filter(Boolean);
  const role = req.user?.role?.toLowerCase?.();
  return role === 'admin' || adminEmails.includes(req.user?.email?.toLowerCase?.());
};

const normalizePricing = (body) => {
  const pricingConfig = parseMaybeJson(body.pricingConfig, {});
  const plans = pricingConfig?.selectedPlans || parseMaybeJson(body.plans, []);
  const type = body.pricingModel || body.pricing || 'free';

  return {
    type: String(type).toLowerCase().includes('free') ? 'free' : type,
    plans: Array.isArray(plans) ? plans : []
  };
};

const buildAgentPayload = (req, ownerId) => {
  const { agentName, description, category, url, playStoreUrl, appStoreUrl } = req.body;

  if (!agentName?.trim()) {
    throw new AppError('agentName is required', 400);
  }

  if (!description?.trim()) {
    throw new AppError('description is required', 400);
  }

  const admin = isAdminUser(req);

  return {
    agentName: agentName.trim(),
    slug: createSlug(agentName),
    description: description.trim(),
    category: normalizeCategory(category),
    platform: req.body.platform || 'AI-MALL',
    url: url || req.body.agentUrl || '',
    playStoreUrl: String(playStoreUrl || req.body.androidUrl || '').trim(),
    appStoreUrl: String(appStoreUrl || req.body.iosUrl || '').trim(),
    pricing: normalizePricing(req.body),
    status: admin ? 'Live' : 'Inactive',
    reviewStatus: admin ? 'Approved' : 'Pending Review',
    visibility: req.body.visibility || 'public',
    owner: ownerId,
    vendor: {
      vendorId: ownerId,
      vendorName: req.user?.companyName || req.user?.name || '',
      dashboardUrl: '',
      authType: ''
    },
    avatar: {
      url: '/logo/Logo.png',
      storagePath: '',
      uploadedAt: null
    },
    source: 'manual'
  };
};

const notifyAgentCreated = async ({ agent, req }) => {
  try {
    if (isAdminUser(req) && agent.status === 'Live') {
      const allUsers = await User.find({}).select('_id').lean();
      const notifications = allUsers.map((user) => ({
        userId: user._id,
        title: 'New App Arrival',
        message: `Exciting News: '${agent.agentName}' has just landed in the AI Mall Marketplace. Deploy it now!`,
        type: 'info',
        role: 'user',
        targetId: agent._id
      }));

      if (notifications.length > 0) {
        await Notification.insertMany(notifications);
      }
      return;
    }

    const admins = await User.find({ role: 'admin' }).select('_id').lean();
    const notifications = admins.map((admin) => ({
      userId: admin._id,
      title: 'Action Required: New Agent Submission',
      message: `A new agent '${agent.agentName}' has been submitted for review by vendor ${req.user?.name || req.user?.email}.`,
      type: 'warning',
      role: 'admin',
      targetId: agent._id
    }));

    if (notifications.length > 0) {
      await Notification.insertMany(notifications);
    }
  } catch (error) {
    console.error('Failed to send agent creation notifications:', error.message);
  }
};

export const createAgentWithAvatar = asyncHandler(async (req, res) => {
  const ownerId = getAuthenticatedUserId(req);
  const agentPayload = buildAgentPayload(req, ownerId);

  let agent = await Agent.create(agentPayload);

  try {
    if (req.file) {
      agent.avatar = await uploadAgentAvatar({
        file: req.file,
        vendorId: ownerId,
        agentId: agent._id.toString()
      });
      await agent.save();
    }
  } catch (error) {
    await Agent.findByIdAndDelete(agent._id);
    throw error;
  }

  await notifyAgentCreated({ agent, req });
  const avatar = await getAvatarForResponse(agent.avatar);

  res.status(201).json({
    success: true,
    agent: {
      id: agent._id,
      name: agent.agentName,
      avatar
    }
  });
});
