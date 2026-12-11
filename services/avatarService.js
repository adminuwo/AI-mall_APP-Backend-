import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import {
  azureBlobEnabled,
  azureBlobSignedUrlTtlSeconds,
  azureBlobSignedUrlsEnabled,
  buildCanonicalAzureBlobUrl,
  getSignedAzureBlobReadUrl,
  uploadBufferToAzureBlob
} from '../config/azureBlob.js';
import {
  buildCanonicalGcsUrl,
  gcsBucketName,
  gcsSignedUrlsEnabled,
  gcsSignedUrlTtlSeconds,
  getSignedGcsReadUrl,
  uploadBufferToGcs
} from '../config/gcs.js';
import { uploadToCloudinary } from './cloudinary.service.js';
import AppError from '../utils/AppError.js';

export const DEFAULT_AGENT_AVATAR_URL = '/logo/Logo.png';
const LEGACY_DEFAULT_AGENT_AVATAR_URL = '/AGENTS_IMG/default.png';
const signedUrlCache = new Map();
const SIGNED_URL_REFRESH_BUFFER_MS = 60 * 1000;
const SIGNED_URL_CACHE_MAX_ITEMS = 1000;

const sanitizePathPart = (value) => {
  const safe = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_');

  return safe || 'unknown';
};

const isDataUrl = (value) => typeof value === 'string' && /^data:/i.test(value.trim());

const convertGoogleDriveUrl = (url) => {
  if (typeof url !== 'string') return url;
  const driveRegex = /(?:drive\.google\.com\/(?:file\/d\/|open\?id=)|docs\.google\.com\/(?:file\/d\/|open\?id=))([a-zA-Z0-9_-]+)/;
  const match = url.match(driveRegex);
  if (match && match[1]) {
    return `https://lh3.googleusercontent.com/d/${match[1]}`;
  }
  return url;
};

const normalizeAvatarUrl = (value) => {
  if (!value || isDataUrl(value)) return DEFAULT_AGENT_AVATAR_URL;
  const converted = convertGoogleDriveUrl(value);
  return converted === LEGACY_DEFAULT_AGENT_AVATAR_URL ? DEFAULT_AGENT_AVATAR_URL : converted;
};

const extractStoragePathFromUrl = (value) => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';

  // Legacy GCS URL: https://storage.googleapis.com/<bucket>/<storagePath>
  const gcsBucket = gcsBucketName || 'ai-mall_objects';
  const gcsMatch = trimmed.match(/^https?:\/\/storage\.googleapis\.com\/([^/]+)\/(.+?)(?:\?.*)?$/i);
  if (gcsMatch && (gcsMatch[1] === gcsBucket || gcsMatch[1] === 'ai-mall_objects')) {
    return decodeURIComponent(gcsMatch[2]);
  }

  // Azure Blob URL: https://<account>.blob.core.windows.net/<container>/<storagePath>
  const azureMatch = trimmed.match(/^https?:\/\/[^.]+\.blob\.core\.windows\.net\/([^/]+)\/(.+?)(?:\?.*)?$/i);
  if (azureMatch) {
    return decodeURIComponent(azureMatch[2]);
  }

  return '';
};

const getCachedSignedUrl = async (storagePath, provider = 'azure') => {
  const now = Date.now();
  const cacheKey = `${provider}:${storagePath}`;
  const ttlSeconds =
    provider === 'azure' ? azureBlobSignedUrlTtlSeconds : gcsSignedUrlTtlSeconds;
  const cached = signedUrlCache.get(cacheKey);

  if (cached && cached.expiresAt > now + SIGNED_URL_REFRESH_BUFFER_MS) {
    return cached.url;
  }

  const url =
    provider === 'azure'
      ? await getSignedAzureBlobReadUrl(storagePath)
      : await getSignedGcsReadUrl(storagePath);

  signedUrlCache.set(cacheKey, {
    url,
    expiresAt: now + ttlSeconds * 1000
  });

  if (signedUrlCache.size > SIGNED_URL_CACHE_MAX_ITEMS) {
    const oldestKey = signedUrlCache.keys().next().value;
    signedUrlCache.delete(oldestKey);
  }

  return url;
};

export const normalizeStoredAvatar = (avatar) => {
  if (!avatar) {
    return {
      url: DEFAULT_AGENT_AVATAR_URL,
      storagePath: '',
      uploadedAt: null
    };
  }

  if (typeof avatar === 'object') {
    const normalizedUrl = normalizeAvatarUrl(avatar.url);
    const storagePath = avatar.storagePath || extractStoragePathFromUrl(normalizedUrl);
    return {
      url: normalizedUrl,
      storagePath,
      uploadedAt: avatar.uploadedAt || null
    };
  }

  const normalizedUrl = normalizeAvatarUrl(avatar);
  return {
    url: normalizedUrl,
    storagePath: extractStoragePathFromUrl(normalizedUrl),
    uploadedAt: null
  };
};

export const getAvatarUrlForResponse = async (avatar) => {
  const responseAvatar = await getAvatarForResponse(avatar);
  return responseAvatar.url;
};

export const getAvatarForResponse = async (avatar) => {
  const storedAvatar = normalizeStoredAvatar(avatar);
  const storagePath = storedAvatar.storagePath || extractStoragePathFromUrl(storedAvatar.url);
  let signed = false;
  let signedUrlExpiresInSeconds = null;
  let url = storedAvatar.url || DEFAULT_AGENT_AVATAR_URL;

  if (storagePath && azureBlobEnabled) {
    if (azureBlobSignedUrlsEnabled) {
      try {
        url = await getCachedSignedUrl(storagePath, 'azure');
        signed = true;
        signedUrlExpiresInSeconds = azureBlobSignedUrlTtlSeconds;
      } catch (error) {
        console.error(
          `[AZURE BLOB SIGNED URL] Failed to sign ${storagePath}: ${error.message}`
        );
        url = buildCanonicalAzureBlobUrl(storagePath);
      }
    } else {
      url = buildCanonicalAzureBlobUrl(storagePath);
    }
  } else if (storagePath && gcsSignedUrlsEnabled) {
    try {
      url = await getCachedSignedUrl(storagePath, 'gcs');
      signed = true;
      signedUrlExpiresInSeconds = gcsSignedUrlTtlSeconds;
    } catch (error) {
      console.error(
        `[GCS SIGNED URL] Failed to sign ${storagePath}: ${error.message}`
      );
    }
  }

  return {
    ...storedAvatar,
    storagePath,
    url,
    signed,
    signedUrlExpiresInSeconds
  };
};

export const optimizeAvatar = async (file) => {
  if (!file?.buffer) {
    throw new AppError('Avatar file is missing', 400);
  }

  return sharp(file.buffer, { failOn: 'warning' })
    .rotate()
    .resize(256, 256, {
      fit: 'cover',
      position: 'center',
      withoutEnlargement: false
    })
    .webp({
      quality: 82,
      effort: 6,
      smartSubsample: true
    })
    .toBuffer();
};

export const uploadAgentAvatar = async ({ file, vendorId, agentId }) => {
  const optimizedBuffer = await optimizeAvatar(file);
  const filename = `${uuidv4()}.webp`;
  const storagePath = [
    'agents',
    sanitizePathPart(vendorId),
    sanitizePathPart(agentId),
    'avatar',
    filename
  ].join('/');

  if (azureBlobEnabled) {
    try {
      await uploadBufferToAzureBlob(storagePath, optimizedBuffer, {
        contentType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
        metadata: {
          originalName: sanitizePathPart(file.originalname || ''),
          optimizedBy: 'sharp',
          width: '256',
          height: '256'
        }
      });

      return {
        url: buildCanonicalAzureBlobUrl(storagePath),
        storagePath,
        uploadedAt: new Date()
      };
    } catch (azureErr) {
      console.warn(
        `⚠️ [AvatarService] Azure Blob upload unavailable (${azureErr.message}), falling back to Cloudinary...`
      );
    }
  }

  try {
    await uploadBufferToGcs(storagePath, optimizedBuffer, {
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
      metadata: {
        originalName: file.originalname || '',
        optimizedBy: 'sharp',
        width: '256',
        height: '256'
      }
    });

    return {
      url: buildCanonicalGcsUrl(storagePath),
      storagePath,
      uploadedAt: new Date()
    };
  } catch (gcsErr) {
    console.warn(`⚠️ [AvatarService] GCS upload unavailable (${gcsErr.message}), falling back to Cloudinary...`);
    const cloudResult = await uploadToCloudinary(optimizedBuffer, {
      folder: `aimall_agents/${sanitizePathPart(vendorId)}/${sanitizePathPart(agentId)}`,
      resource_type: 'image',
      format: 'webp'
    });
    return {
      url: cloudResult.secure_url,
      storagePath: '',
      uploadedAt: new Date()
    };
  }
};
