import { registerAs } from '@nestjs/config';

export default registerAs('files', () => {
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  return {
    s3: {
      bucket: process.env.S3_BUCKET?.trim() || undefined,
      region:
        process.env.S3_REGION?.trim() ||
        process.env.AWS_REGION?.trim() ||
        (endpoint ? 'auto' : undefined),
      endpoint,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE?.trim().toLowerCase() === 'true',
      publicBaseUrl: process.env.S3_PUBLIC_BASE_URL?.trim() || undefined,
      keyPrefix: process.env.S3_KEY_PREFIX?.trim() || 'media',
    },
  };
});
