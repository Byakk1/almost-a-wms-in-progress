import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class CreateEquipmentTaskDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsIn(['AGV', 'CONVEYOR', 'SORTER', 'ASRS'])
  equipmentType?: 'AGV' | 'CONVEYOR' | 'SORTER' | 'ASRS';

  @IsIn(['PUTAWAY', 'PICK', 'REPLENISH', 'MOVE'])
  taskType!: 'PUTAWAY' | 'PICK' | 'REPLENISH' | 'MOVE';

  @IsOptional() @IsString() refType?: string;
  @IsOptional() @IsString() refId?: string;
  @IsOptional() @IsString() refNo?: string;
  @IsOptional() @IsString() fromLocationCode?: string;
  @IsOptional() @IsString() toLocationCode?: string;
  @IsOptional() @IsString() sku?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  qty?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  timeoutSec?: number;
}

export class EquipmentCallbackDto {
  @IsIn(['ACK', 'COMPLETE', 'FAIL'])
  event!: 'ACK' | 'COMPLETE' | 'FAIL';

  @IsOptional()
  @IsString()
  externalTaskId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  errorMessage?: string;
}

export class SweepTimeoutsDto {
  @IsOptional()
  @IsBoolean()
  autoCompensate?: boolean;
}

export class CompensateEquipmentTaskDto {
  @IsString()
  @IsNotEmpty({ message: '补偿说明不能为空' })
  @MaxLength(500)
  note!: string;
}
