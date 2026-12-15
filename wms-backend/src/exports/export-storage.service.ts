import * as fs from 'node:fs';
import * as path from 'node:path';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';

export interface ExportStorage {
  createTempPath(tempName: string): Promise<string>;
  putFromFile(tempFilePath: string, storageKey: string): Promise<{ storageKey: string; sizeBytes: number }>;
  getReadStream(storageKey: string): Promise<fs.ReadStream>;
  exists(storageKey: string): Promise<boolean>;
  delete(storageKey: string): Promise<void>;
}

@Injectable()
export class LocalDiskExportStorage implements ExportStorage {
  private readonly logger = new Logger(LocalDiskExportStorage.name);
  private readonly baseDir: string;
  private readonly tmpDir: string;

  constructor() {
    const configured = process.env.EXPORT_STORAGE_DIR?.trim();
    this.baseDir = path.resolve(configured || path.join(process.cwd(), 'data', 'exports'));
    this.tmpDir = path.join(this.baseDir, '.tmp');
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  private async ensureDirs(): Promise<void> {
    await fs.promises.mkdir(this.baseDir, { recursive: true });
    await fs.promises.mkdir(this.tmpDir, { recursive: true });
  }

  /**
   * Resolve a storage key strictly inside `baseDir`.
   * Rejects any path-traversal attempt (`..`, absolute paths, drive letters, path separators).
   */
  resolveSafePath(storageKey: string): string {
    const cleaned = storageKey?.trim();
    if (!cleaned) {
      throw new BadRequestException('无效的导出存储路径');
    }
    const base = path.basename(cleaned);
    if (
      base !== cleaned ||
      cleaned.includes('..') ||
      cleaned.includes('/') ||
      cleaned.includes('\\') ||
      cleaned.includes('\0')
    ) {
      throw new BadRequestException('非法的文件存储路径');
    }
    const resolved = path.resolve(this.baseDir, base);
    const prefix = this.baseDir.endsWith(path.sep) ? this.baseDir : `${this.baseDir}${path.sep}`;
    if (!resolved.startsWith(prefix)) {
      throw new BadRequestException('文件路径越界');
    }
    return resolved;
  }

  async createTempPath(tempName: string): Promise<string> {
    await this.ensureDirs();
    const safeName = path.basename(tempName).replace(/[^A-Za-z0-9._-]/g, '_');
    return path.join(this.tmpDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`);
  }

  async putFromFile(
    tempFilePath: string,
    storageKey: string,
  ): Promise<{ storageKey: string; sizeBytes: number }> {
    await this.ensureDirs();
    const safeKey = path.basename(storageKey).replace(/[^A-Za-z0-9._-]/g, '_');
    const destPath = this.resolveSafePath(safeKey);
    try {
      await fs.promises.rename(tempFilePath, destPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EXDEV') {
        await fs.promises.copyFile(tempFilePath, destPath);
        await fs.promises.unlink(tempFilePath).catch(() => undefined);
      } else {
        throw err;
      }
    }
    const stat = await fs.promises.stat(destPath);
    return { storageKey: safeKey, sizeBytes: stat.size };
  }

  async exists(storageKey: string): Promise<boolean> {
    try {
      const fullPath = this.resolveSafePath(storageKey);
      await fs.promises.access(fullPath, fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  async getReadStream(storageKey: string): Promise<fs.ReadStream> {
    const fullPath = this.resolveSafePath(storageKey);
    await fs.promises.access(fullPath, fs.constants.R_OK);
    return fs.createReadStream(fullPath);
  }

  async delete(storageKey: string): Promise<void> {
    try {
      const fullPath = this.resolveSafePath(storageKey);
      await fs.promises.unlink(fullPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        this.logger.warn(`Failed to delete export artifact ${storageKey}: ${String(err)}`);
      }
    }
  }
}
