import {
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateShipmentManifestDto {
  @IsString()
  @IsNotEmpty({ message: '请选择仓库' })
  warehouseId!: string;

  @IsString()
  @IsNotEmpty({ message: '请选择承运商' })
  @MaxLength(80)
  carrier!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  batchLabel?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  outboundOrderIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}

export class AddManifestOrdersDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  outboundOrderIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  trackingNos?: string[];
}

export class HandoverManifestDto {
  @IsString()
  @IsNotEmpty({ message: '请填写承运商司机或签收人姓名' })
  @MaxLength(80)
  driverName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  driverPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  vehicleNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}
