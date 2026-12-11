import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class BindSerialsToOrderDto {
  @IsString()
  @IsNotEmpty()
  outboundOrderId!: string;

  @IsArray()
  @IsString({ each: true })
  serialNos!: string[];
}

export class UpdateSerialStatusDto {
  @IsIn(['IN_STOCK', 'DAMAGED', 'SCRAPPED', 'RETURNED'])
  status!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;
}
