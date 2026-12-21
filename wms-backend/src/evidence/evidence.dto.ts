import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const EVIDENCE_ENTITY_TYPES = [
  'RECEIVING_DISCREPANCY',
  'RECEIVING_EXCEPTION',
  'RECEIVING_ORDER',
  'RETURN_ITEM',
  'VAS',
  'UNCLAIMED',
  'PACK',
] as const;

export type EvidenceEntityType = (typeof EVIDENCE_ENTITY_TYPES)[number];

export const ALLOWED_EVIDENCE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
] as const;

export type AllowedEvidenceMimeType = (typeof ALLOWED_EVIDENCE_MIME_TYPES)[number];

export const MAX_EVIDENCE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

export class PresignEvidenceDto {
  @IsString()
  @IsNotEmpty({ message: 'warehouseId 不能为空' })
  warehouseId!: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsIn(EVIDENCE_ENTITY_TYPES, { message: `entityType 必须为 ${EVIDENCE_ENTITY_TYPES.join(' / ')}` })
  entityType!: EvidenceEntityType;

  @IsString()
  @IsNotEmpty({ message: 'entityId 不能为空' })
  @MaxLength(120)
  entityId!: string;

  @IsIn(ALLOWED_EVIDENCE_MIME_TYPES, {
    message: `仅支持以下媒体类型：${ALLOWED_EVIDENCE_MIME_TYPES.join(' / ')}`,
  })
  mediaType!: AllowedEvidenceMimeType;

  @Type(() => Number)
  @IsInt({ message: '文件大小必须为整数（字节）' })
  @Min(1, { message: '文件大小必须大于 0' })
  @Max(MAX_EVIDENCE_SIZE_BYTES, { message: '单个留证文件大小不能超过 15 MB' })
  sizeBytes!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;
}

export class CommitEvidenceDto {
  @IsString()
  @IsNotEmpty({ message: 'warehouseId 不能为空' })
  warehouseId!: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsIn(EVIDENCE_ENTITY_TYPES)
  entityType!: EvidenceEntityType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  entityId!: string;

  @IsString()
  @IsNotEmpty({ message: 'objectKey 不能为空' })
  @MaxLength(300)
  objectKey!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i, { message: 'sha256 必须为 64 位十六进制哈希值' })
  sha256!: string;

  @IsIn(ALLOWED_EVIDENCE_MIME_TYPES)
  mediaType!: AllowedEvidenceMimeType;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_EVIDENCE_SIZE_BYTES)
  sizeBytes!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;
}

export class ListEvidenceQueryDto {
  @IsIn(EVIDENCE_ENTITY_TYPES)
  entityType!: EvidenceEntityType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  entityId!: string;
}
