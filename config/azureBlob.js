import {
  BlobSASPermissions,
  BlobServiceClient,
  SASProtocol,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters
} from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import AppError from '../utils/AppError.js';

const parseBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
};

const parsePositiveInteger = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseConnectionString = (connectionString) => {
  const parts = {};
  for (const segment of String(connectionString || '').split(';')) {
    const idx = segment.indexOf('=');
    if (idx <= 0) continue;
    const key = segment.slice(0, idx).trim();
    const val = segment.slice(idx + 1).trim();
    if (key) parts[key] = val;
  }
  return parts;
};

export const azureStorageAccountName = (
  process.env.AZURE_STORAGE_ACCOUNT_NAME || 'aisastorageobject'
).trim();
export const azureStorageContainerName = (
  process.env.AZURE_STORAGE_CONTAINER_NAME || 'aisa-objects'
).trim();
export const azureBlobPublicBaseUrl = (
  process.env.AZURE_BLOB_PUBLIC_BASE_URL ||
  `https://${azureStorageAccountName}.blob.core.windows.net/${azureStorageContainerName}`
).replace(/\/+$/, '');

const connectionString = (process.env.AZURE_STORAGE_CONNECTION_STRING || '').trim();

export const azureBlobEnabled = parseBoolean(
  process.env.AZURE_BLOB_ENABLED,
  Boolean(azureStorageAccountName || connectionString)
);
export const azureBlobSignedUrlsEnabled =
  azureBlobEnabled && parseBoolean(process.env.AZURE_BLOB_SIGNED_URL_ENABLED, true);
export const azureBlobSignedUrlTtlSeconds = Math.min(
  parsePositiveInteger(process.env.AZURE_BLOB_SIGNED_URL_TTL_SECONDS, 3600),
  604800
);

let blobServiceClient = null;
let sharedKeyCredential = null;
let cachedDelegationKey = null;
let cachedDelegationKeyExpiresAt = 0;
let pendingDelegationKeyPromise = null;

const getBlobServiceClient = () => {
  if (!azureBlobEnabled) {
    throw new AppError('Azure Blob Storage is disabled in this environment', 503);
  }

  if (blobServiceClient) {
    return blobServiceClient;
  }

  if (connectionString) {
    blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
    const parsed = parseConnectionString(connectionString);
    if (parsed.AccountName && parsed.AccountKey) {
      sharedKeyCredential = new StorageSharedKeyCredential(
        parsed.AccountName,
        parsed.AccountKey
      );
    }
    return blobServiceClient;
  }

  if (!azureStorageAccountName) {
    throw new AppError('AZURE_STORAGE_ACCOUNT_NAME is not configured', 500);
  }

  const credential = new DefaultAzureCredential();
  blobServiceClient = new BlobServiceClient(
    `https://${azureStorageAccountName}.blob.core.windows.net`,
    credential
  );
  return blobServiceClient;
};

const getContainerClient = () => {
  if (!azureStorageContainerName) {
    throw new AppError('AZURE_STORAGE_CONTAINER_NAME is not configured', 500);
  }
  return getBlobServiceClient().getContainerClient(azureStorageContainerName);
};

const encodeStoragePath = (storagePath) =>
  String(storagePath || '')
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');

export const buildCanonicalAzureBlobUrl = (storagePath) => {
  const encodedPath = encodeStoragePath(storagePath);
  return `${azureBlobPublicBaseUrl}/${encodedPath}`;
};

const getCachedUserDelegationKey = async (minRequiredExpiryMs) => {
  const now = Date.now();
  const refreshBufferMs = 5 * 60 * 1000;

  if (
    cachedDelegationKey &&
    cachedDelegationKeyExpiresAt > Math.max(now + refreshBufferMs, minRequiredExpiryMs)
  ) {
    return cachedDelegationKey;
  }

  if (pendingDelegationKeyPromise) {
    return pendingDelegationKeyPromise;
  }

  pendingDelegationKeyPromise = (async () => {
    const startsOn = new Date(now - 5 * 60 * 1000);
    // Cache delegation key for up to 24h (or TTL + 1h, capped at 7 days)
    const keyLifetimeMs = Math.min(
      Math.max(azureBlobSignedUrlTtlSeconds * 1000 + 60 * 60 * 1000, 24 * 60 * 60 * 1000),
      7 * 24 * 60 * 60 * 1000
    );
    const expiresOn = new Date(now + keyLifetimeMs);
    const key = await getBlobServiceClient().getUserDelegationKey(startsOn, expiresOn);
    cachedDelegationKey = key;
    cachedDelegationKeyExpiresAt = expiresOn.getTime();
    return key;
  })();

  try {
    return await pendingDelegationKeyPromise;
  } finally {
    pendingDelegationKeyPromise = null;
  }
};

export const uploadBufferToAzureBlob = async (storagePath, buffer, options = {}) => {
  const normalizedPath = String(storagePath || '').replace(/^\/+/, '');
  if (!normalizedPath || !buffer?.length) {
    throw new AppError('Azure Blob upload requires a storage path and file buffer', 400);
  }

  const blockBlobClient = getContainerClient().getBlockBlobClient(normalizedPath);
  const uploadResponse = await blockBlobClient.uploadData(buffer, {
    blobHTTPHeaders: {
      blobContentType: options.contentType || 'application/octet-stream',
      ...(options.cacheControl ? { blobCacheControl: options.cacheControl } : {})
    },
    ...(options.metadata ? { metadata: options.metadata } : {})
  });

  return {
    etag: uploadResponse.etag,
    storagePath: normalizedPath,
    url: buildCanonicalAzureBlobUrl(normalizedPath)
  };
};

export const getSignedAzureBlobReadUrl = async (storagePath) => {
  const normalizedPath = String(storagePath || '').replace(/^\/+/, '');
  if (!normalizedPath) {
    throw new AppError('Azure Blob storage path is required for signed URL generation', 400);
  }

  const client = getBlobServiceClient();
  const now = Date.now();
  const startsOn = new Date(now - 5 * 60 * 1000);
  const expiresOn = new Date(now + azureBlobSignedUrlTtlSeconds * 1000);

  const sasOptions = {
    containerName: azureStorageContainerName,
    blobName: normalizedPath,
    permissions: BlobSASPermissions.parse('r'),
    protocol: SASProtocol.Https,
    startsOn,
    expiresOn
  };

  let sasToken = '';
  if (sharedKeyCredential) {
    sasToken = generateBlobSASQueryParameters(sasOptions, sharedKeyCredential).toString();
  } else {
    const delegationKey = await getCachedUserDelegationKey(expiresOn.getTime());
    const accountName = client.accountName || azureStorageAccountName;
    sasToken = generateBlobSASQueryParameters(
      sasOptions,
      delegationKey,
      accountName
    ).toString();
  }

  return `${buildCanonicalAzureBlobUrl(normalizedPath)}?${sasToken}`;
};

export default {
  azureBlobEnabled,
  azureBlobSignedUrlsEnabled,
  azureBlobSignedUrlTtlSeconds,
  azureStorageAccountName,
  azureStorageContainerName,
  azureBlobPublicBaseUrl,
  buildCanonicalAzureBlobUrl,
  uploadBufferToAzureBlob,
  getSignedAzureBlobReadUrl
};
