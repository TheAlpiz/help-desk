import * as Minio from "minio";
import { env } from "./env";

export const minioClient = new Minio.Client({
  endPoint: env.MINIO_ENDPOINT,
  port: env.MINIO_PORT,
  useSSL: env.MINIO_USE_SSL,
  accessKey: env.MINIO_ACCESS_KEY,
  secretKey: env.MINIO_SECRET_KEY,
});

// Separate client used only for presigning. Points to the public endpoint so
// the signature is computed against the correct host from the start — rewriting
// the host after signing breaks the signature because `host` is in
// X-Amz-SignedHeaders. Falls back to the internal client when no public URL set.
function makePresignClient(): Minio.Client {
  if (!env.MINIO_PUBLIC_URL) return minioClient;
  const pub = new URL(env.MINIO_PUBLIC_URL);
  const useSSL = pub.protocol === "https:";
  const port = pub.port ? parseInt(pub.port, 10) : useSSL ? 443 : 80;
  return new Minio.Client({
    endPoint: pub.hostname,
    port,
    useSSL,
    accessKey: env.MINIO_ACCESS_KEY,
    secretKey: env.MINIO_SECRET_KEY,
  });
}

export const minioPresignClient = makePresignClient();

export const BUCKET_NAME = "helpdesk-attachments";
export const AUDIT_ARCHIVE_BUCKET = "helpdesk-audit-archives";
export const TICKET_ARCHIVE_BUCKET = "helpdesk-ticket-archives";
// Anonymously world-readable — only for assets that must load in third-party
// contexts without auth (email clients fetching {{organization_logo_url}}).
// Never put anything tenant-sensitive here; use BUCKET_NAME + presigned URLs.
export const PUBLIC_BUCKET_NAME = "helpdesk-public";

const PUBLIC_READ_POLICY = (bucket: string) => JSON.stringify({
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { AWS: ["*"] },
      Action: ["s3:GetObject"],
      Resource: [`arn:aws:s3:::${bucket}/*`],
    },
  ],
});

export const initMinio = async () => {
  try {
    for (const bucket of [BUCKET_NAME, AUDIT_ARCHIVE_BUCKET, TICKET_ARCHIVE_BUCKET, PUBLIC_BUCKET_NAME]) {
      const exists = await minioClient.bucketExists(bucket);
      if (!exists) {
        await minioClient.makeBucket(bucket, "us-east-1");
        console.log(`MinIO: Bucket '${bucket}' created.`);
      }
    }
    // Idempotent — cheap to re-apply every boot, and catches a bucket that
    // already existed (e.g. from an older deploy) without the public policy.
    await minioClient.setBucketPolicy(PUBLIC_BUCKET_NAME, PUBLIC_READ_POLICY(PUBLIC_BUCKET_NAME));
  } catch (err) {
    console.error("MinIO Initialization Error:", err);
  }
};

/** Permanent public URL for an object in PUBLIC_BUCKET_NAME (no expiry, unlike presigned URLs). */
export function publicObjectUrl(storageKey: string): string {
  const base = env.MINIO_PUBLIC_URL || `${env.MINIO_USE_SSL ? "https" : "http"}://${env.MINIO_ENDPOINT}:${env.MINIO_PORT}`;
  return `${base.replace(/\/$/, "")}/${PUBLIC_BUCKET_NAME}/${storageKey}`;
}
