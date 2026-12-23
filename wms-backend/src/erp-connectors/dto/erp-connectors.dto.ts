import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const ERP_PLATFORMS = [
  'SHOPIFY',
  'AMAZON_SP_API',
  'TIKTOK_SHOP',
  'TEMU',
  'TEMU_SEMI',
  'WOOCOMMERCE',
  'LINGXING',
  'DIANXIAOMI',
  'CUSTOM_ERP',
] as const;

export const SKU_MAPPING_PLATFORMS = [
  'ALL',
  'SHOPIFY',
  'AMAZON',
  'AMAZON_SP_API',
  'TEMU',
  'WOOCOMMERCE',
  'LINGXING',
  'DIANXIAOMI',
  'TIKTOK_SHOP',
] as const;

export const ERP_APP_STATUSES = ['ACTIVE', 'AUTH_EXPIRED', 'PAUSED'] as const;

export class CreateErpAppDto {
  @IsOptional()
  @IsString()
  customerId?: string;

  @IsString()
  @IsNotEmpty({ message: '请选择默认履约仓库' })
  defaultWarehouseId!: string;

  @IsIn(ERP_PLATFORMS, { message: `平台可选：${ERP_PLATFORMS.join(' / ')}` })
  platform!: (typeof ERP_PLATFORMS)[number];

  @IsString()
  @IsNotEmpty({ message: '请填写店铺域名或 ERP 应用标识' })
  @MaxLength(160)
  shopDomainOrAppId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  credentials?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  webhookSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  shopifyLocationId?: string;

  @IsOptional()
  @IsBoolean()
  syncOrdersEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  syncStockEnabled?: boolean;
}

export class UpdateErpAppDto {
  @IsOptional()
  @IsString()
  defaultWarehouseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  credentials?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  webhookSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  shopifyLocationId?: string;

  @IsOptional()
  @IsBoolean()
  syncOrdersEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  syncStockEnabled?: boolean;

  @IsOptional()
  @IsIn(ERP_APP_STATUSES)
  status?: (typeof ERP_APP_STATUSES)[number];
}

export class CreateChannelSkuMappingDto {
  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsIn(SKU_MAPPING_PLATFORMS, { message: `平台可选：${SKU_MAPPING_PLATFORMS.join(' / ')}` })
  platform?: (typeof SKU_MAPPING_PLATFORMS)[number];

  @IsString()
  @IsNotEmpty({ message: '请填写平台外部 SKU / 组合装编码' })
  @MaxLength(100)
  externalSkuCode!: string;

  @IsString()
  @IsNotEmpty({ message: '请选择映射的仓内物理商品' })
  productId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1, { message: '组合倍数必须 ≥ 1' })
  bundleMultiplier?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  externalInventoryItemId?: string;
}

export class ResolveSkuItemDto {
  @IsString()
  @IsNotEmpty()
  skuCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  qty!: number;
}

export class ResolveSkuMappingsDto {
  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsString()
  platform?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ResolveSkuItemDto)
  items!: ResolveSkuItemDto[];
}

// ─── Open ERP Standard Compatibility Gateway DTOs (店小秘/领星/马帮/妙手) ──

export class ErpCreateSkuDto {
  @IsString()
  @IsNotEmpty({ message: 'sku 不能为空' })
  @MaxLength(80)
  sku!: string;

  @IsString()
  @IsNotEmpty({ message: '商品名称不能为空' })
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  externalSkuCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  barcode?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  weightKg?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  lengthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  widthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  heightCm?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  hsCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  originCountry?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  declaredValue?: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;
}

export class ErpOrderLineDto {
  @IsString()
  @IsNotEmpty({ message: '明细 skuCode 不能为空' })
  @MaxLength(100)
  skuCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1, { message: '明细数量必须 ≥ 1' })
  qty!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  declaredValue?: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;
}

export class ErpCreateOrderDto {
  @IsString()
  @IsNotEmpty({ message: '外部订单号 referenceNo 不能为空' })
  @MaxLength(100)
  referenceNo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platform?: string; // LINGXING | DIANXIAOMI | SHOPIFY | TEMU | AMAZON | CUSTOM_ERP

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platformChannel?: string; // PRD-306: TIKTOK_SEMI | TEMU_SEMI | SHEIN_SEMI | AMAZON_FBM | SHOPIFY

  @IsOptional()
  @IsDateString()
  shipByDeadlineAt?: string; // PRD-306: 平台最晚出库 SLA 截止时间

  @IsOptional()
  @IsString()
  @MaxLength(100)
  platformOrderNo?: string;

  @IsOptional()
  @IsString()
  warehouseCode?: string;

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  shippingMethod?: string;

  @IsString()
  @IsNotEmpty({ message: '收件人姓名不能为空' })
  @MaxLength(120)
  recipientName!: string;

  @IsOptional() @IsString() @MaxLength(120) recipientCompany?: string;
  @IsOptional() @IsString() @MaxLength(50) recipientPhone?: string;
  @IsOptional() @IsString() @MaxLength(120) recipientEmail?: string;
  @IsString() @IsNotEmpty({ message: '收件国家不能为空' }) @MaxLength(8) recipientCountry!: string;
  @IsOptional() @IsString() @MaxLength(80) recipientProvince?: string;
  @IsOptional() @IsString() @MaxLength(80) recipientCity?: string;
  @IsOptional() @IsString() @MaxLength(40) recipientZip?: string;
  @IsString() @IsNotEmpty({ message: '收件地址不能为空' }) @MaxLength(240) recipientAddress1!: string;
  @IsOptional() @IsString() @MaxLength(240) recipientAddress2?: string;
  @IsOptional() @IsString() @MaxLength(300) remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '订单至少包含 1 条商品明细' })
  @ValidateNested({ each: true })
  @Type(() => ErpOrderLineDto)
  items!: ErpOrderLineDto[];
}

export class ErpCancelOrderDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class ErpAsnItemDto {
  @IsString()
  @IsNotEmpty({ message: 'ASN 明细 skuCode 不能为空' })
  @MaxLength(100)
  skuCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1, { message: 'ASN 预期数量必须 ≥ 1' })
  expectedQty!: number;
}

export class ErpCreateReceivingOrderDto {
  @IsString()
  @IsNotEmpty({ message: '外部入库预报单号 externalAsnNo 不能为空' })
  @MaxLength(100)
  externalAsnNo!: string;

  @IsOptional() @IsString() warehouseCode?: string;
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @IsString() trackingNo?: string;
  @IsOptional() @IsString() storageType?: string;
  @IsOptional() @IsString() containerNo?: string;
  @IsOptional() @IsString() sealNo?: string;
  @IsOptional() @IsString() arrivalType?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) palletCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) cartonCount?: number;
  @IsOptional() @IsString() platform?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '入库预报至少包含 1 条商品明细' })
  @ValidateNested({ each: true })
  @Type(() => ErpAsnItemDto)
  items!: ErpAsnItemDto[];
}

export class ErpUploadPlatformLabelDto {
  @IsString()
  @IsNotEmpty({ message: '平台官方运单号 trackingNo 不能为空' })
  @MaxLength(120)
  trackingNo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  carrier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  serviceLevel?: string;

  @IsOptional()
  @IsIn(['PDF', 'ZPL', 'PNG'])
  format?: 'PDF' | 'ZPL' | 'PNG';

  @IsOptional()
  @IsString()
  @MaxLength(160)
  fileName?: string;

  @IsString({ message: '必须提供 Base64 编码的面单文件（contentBase64）' })
  @IsNotEmpty({ message: '必须提供 Base64 编码的面单文件（contentBase64）' })
  contentBase64!: string;
}

export class ErpReturnItemDto {
  @IsString()
  @IsNotEmpty({ message: '退货明细 skuCode 不能为空' })
  @MaxLength(100)
  skuCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1, { message: '退货预期数量必须 ≥ 1' })
  expectedQty!: number;
}

export class ErpCreateReturnOrderDto {
  @IsOptional() @IsString() @MaxLength(100) outboundOrderRef?: string;
  @IsOptional() @IsString() @MaxLength(120) trackingNo?: string;
  @IsOptional() @IsString() @MaxLength(80) carrier?: string;
  @IsOptional() @IsString() warehouseCode?: string;
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
  @IsOptional() @IsString() platform?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '退货预报至少包含 1 条商品明细' })
  @ValidateNested({ each: true })
  @Type(() => ErpReturnItemDto)
  items!: ErpReturnItemDto[];
}
