import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { jwtSecret } from '../common/secrets';

export interface PresignedUploadResult {
  uploadUrl: string;
  objectKey: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresInSeconds: number;
  storageMode: 's3' | 'local';
}

export interface HeadObjectResult {
  exists: boolean;
  sizeBytes: number;
  sha256Actual?: string;
}

export interface EvidenceStorage {
  readonly mode: 's3' | 'local';
  presignPut(params: {
    objectKey: string;
    mediaType: string;
    sizeBytes: number;
    expiresInSeconds?: number;
  }): Promise<PresignedUploadResult>;
  headObject(objectKey: string): Promise<HeadObjectResult>;
  presignGet(params: {
    objectKey: string;
    expiresInSeconds?: number;
    fileName?: string | null;
  }): Promise<{ url: string; expiresInSeconds: number }>;
  putBuffer(objectKey: string, content: Buffer, mediaType: string): Promise<void>;
  getBuffer(objectKey: string): Promise<Buffer>;
}

interface LocalSignedTokenPayload {
  op: 'put' | 'get';
  key: string;
  mime?: string;
  maxBytes?: number;
  exp: number;
}

/**
 * Dual-mode Object Storage adapter for Evidence & Label offload:
 * - Uses S3/MinIO/Cloudflare R2 when `EVIDENCE_STORAGE=s3` (or `S3_BUCKET` is configured).
 * - Falls back to local disk (`EVIDENCE_STORAGE_DIR`, default `data/evidence`) with
 *   HMAC-SHA256 signed upload/download URLs so the exact same presign -> PUT -> commit -> GET
 *   contract works seamlessly in local dev, CI, and single-node Docker deployments.
 */
@Injectable()
export class EvidenceStorageService implements EvidenceStorage {
  private readonly logger = new Logger(EvidenceStorageService.name);
  readonly mode: 's3' | 'local';
  private readonly s3Client: S3Client | null;
  private readonly bucket: string | null;
  private readonly baseDir: string;

  constructor() {
    const requestedMode = (process.env.EVIDENCE_STORAGE ?? '').trim().toLowerCase();
    const bucket = (process.env.S3_BUCKET ?? '').trim();
    const useS3 = requestedMode === 's3' || (requestedMode === '' && bucket.length > 0);

    this.baseDir = path.resolve(
      process.env.EVIDENCE_STORAGE_DIR?.trim() || path.join(process.cwd(), 'data', 'evidence'),
    );

    if (useS3 && bucket) {
      this.mode = 's3';
      this.bucket = bucket;
      const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
      this.s3Client = new S3Client({
        region: process.env.S3_REGION?.trim() || 'us-east-1',
        ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
        ...(process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY
          ? {
              credentials: {
                accessKeyId: process.env.S3_ACCESS_KEY.trim(),
                secretAccessKey: process.env.S3_SECRET_KEY.trim(),
              },
            }
          : {}),
      });
    } else {
      this.mode = 'local';
      this.bucket = null;
      this.s3Client = null;
      if (requestedMode === 's3' && !bucket) {
        this.logger.warn('EVIDENCE_STORAGE=s3 set without S3_BUCKET; falling back to local disk');
      }
    }
  }

  /** Rejects path traversal (`..`, absolute paths, null bytes, backslashes). */
  resolveSafeKey(objectKey: string): string {
    const cleaned = objectKey?.trim();
    if (
      !cleaned ||
      cleaned.startsWith('/') ||
      cleaned.includes('\\') ||
      cleaned.includes('\0') ||
      cleaned.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
    ) {
      throw new BadRequestException('无效的对象存储路径（objectKey）');
    }
    const target = path.resolve(this.baseDir, cleaned);
    const rel = path.relative(this.baseDir, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new BadRequestException('非法的对象存储路径');
    }
    return target;
  }

  signLocalToken(payload: LocalSignedTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', jwtSecret()).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyLocalToken(token: string, expectedOp: 'put' | 'get'): LocalSignedTokenPayload {
    const parts = (token ?? '').split('.');
    if (parts.length !== 2) {
      throw new UnauthorizedException('无效的签名上传/下载令牌');
    }
    const [encoded, sig] = parts;
    const expectedSig = createHmac('sha256', jwtSecret()).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('签名令牌校验失败');
    }
    let parsed: LocalSignedTokenPayload;
    try {
      parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('令牌内容无效');
    }
    if (parsed.op !== expectedOp) {
      throw new UnauthorizedException('令牌用途不匹配');
    }
    if (!parsed.exp || Date.now() > parsed.exp) {
      throw new UnauthorizedException('签名链接已过期，请重新获取');
    }
    return parsed;
  }

  async presignPut(params: {
    objectKey: string;
    mediaType: string;
    sizeBytes: number;
    expiresInSeconds?: number;
  }): Promise<PresignedUploadResult> {
    this.resolveSafeKey(params.objectKey);
    const expiresInSeconds = params.expiresInSeconds ?? 300;

    if (this.mode === 's3' && this.s3Client && this.bucket) {
      const cmd = new PutObjectCommand({
        Bucket: this.bucket,
        Key: params.objectKey,
        ContentType: params.mediaType,
        ContentLength: params.sizeBytes,
      });
      const uploadUrl = await getSignedUrl(this.s3Client, cmd, { expiresIn: expiresInSeconds });
      return {
        uploadUrl,
        objectKey: params.objectKey,
        method: 'PUT',
        headers: { 'Content-Type': params.mediaType },
        expiresInSeconds,
        storageMode: 's3',
      };
    }

    const token = this.signLocalToken({
      op: 'put',
      key: params.objectKey,
      mime: params.mediaType,
      maxBytes: params.sizeBytes,
      exp: Date.now() + expiresInSeconds * 1000,
    });
    return {
      uploadUrl: `/api/v1/evidence/local-upload/${encodeURIComponent(token)}`,
      objectKey: params.objectKey,
      method: 'PUT',
      headers: { 'Content-Type': params.mediaType },
      expiresInSeconds,
      storageMode: 'local',
    };
  }

  async headObject(objectKey: string): Promise<HeadObjectResult> {
    const safePath = this.resolveSafeKey(objectKey);

    if (this.mode === 's3' && this.s3Client && this.bucket) {
      try {
        const res = await this.s3Client.send(
          new HeadObjectCommand({ Bucket: this.bucket, Key: objectKey }),
        );
        return {
          exists: true,
          sizeBytes: Number(res.ContentLength ?? 0),
        };
      } catch {
        return { exists: false, sizeBytes: 0 };
      }
    }

    try {
      const stat = await fs.promises.stat(safePath);
      if (!stat.isFile()) return { exists: false, sizeBytes: 0 };
      const buf = await fs.promises.readFile(safePath);
      const sha256Actual = createHash('sha256').update(buf).digest('hex');
      return { exists: true, sizeBytes: stat.size, sha256Actual };
    } catch {
      return { exists: false, sizeBytes: 0 };
    }
  }

  async presignGet(params: {
    objectKey: string;
    expiresInSeconds?: number;
    fileName?: string | null;
  }): Promise<{ url: string; expiresInSeconds: number }> {
    this.resolveSafeKey(params.objectKey);
    const expiresInSeconds = params.expiresInSeconds ?? 300;

    if (this.mode === 's3' && this.s3Client && this.bucket) {
      const cmd = new GetObjectCommand({
        Bucket: this.bucket,
        Key: params.objectKey,
        ...(params.fileName
          ? { ResponseContentDisposition: `inline; filename="${params.fileName.replace(/"/g, '')}"` }
          : {}),
      });
      const url = await getSignedUrl(this.s3Client, cmd, { expiresIn: expiresInSeconds });
      return { url, expiresInSeconds };
    }

    const token = this.signLocalToken({
      op: 'get',
      key: params.objectKey,
      exp: Date.now() + expiresInSeconds * 1000,
    });
    return {
      url: `/api/v1/evidence/local-download/${encodeURIComponent(token)}`,
      expiresInSeconds,
    };
  }

  async putBuffer(objectKey: string, content: Buffer, mediaType: string): Promise<void> {
    const safePath = this.resolveSafeKey(objectKey);
    if (this.mode === 's3' && this.s3Client && this.bucket) {
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          Body: content,
          ContentType: mediaType,
          ContentLength: content.length,
        }),
      );
      return;
    }
    await fs.promises.mkdir(path.dirname(safePath), { recursive: true });
    await fs.promises.writeFile(safePath, content);
  }

  async getBuffer(objectKey: string): Promise<Buffer> {
    const safePath = this.resolveSafeKey(objectKey);
    if (this.mode === 's3' && this.s3Client && this.bucket) {
      const res = await this.s3Client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }),
      );
      const chunks: Buffer[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    }
    return fs.promises.readFile(safePath);
  }
}
