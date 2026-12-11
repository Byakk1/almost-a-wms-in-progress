import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export const DOCK_APPOINTMENT_KINDS = ['INBOUND', 'OUTBOUND', 'CYCLE_COUNT'] as const;
export type DockAppointmentKind = (typeof DOCK_APPOINTMENT_KINDS)[number];

export const DOCK_APPOINTMENT_STATUSES = [
  'SCHEDULED',
  'CHECKED_IN',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type DockAppointmentStatus = (typeof DOCK_APPOINTMENT_STATUSES)[number];

export const DOCK_REF_TYPES = ['RECEIVING_ORDER', 'OUTBOUND_ORDER', 'WAVE', 'STOCK_COUNT'] as const;

export class CreateDockAppointmentDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsString()
  @IsNotEmpty({ message: '预约标题不能为空' })
  @MaxLength(160)
  title!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '预约日期格式必须为 YYYY-MM-DD' })
  appointmentDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  timeSlot?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  gate?: string;

  @IsIn(DOCK_APPOINTMENT_KINDS, { message: `作业类型必须是 ${DOCK_APPOINTMENT_KINDS.join(' / ')}` })
  kind!: DockAppointmentKind;

  @IsOptional()
  @IsString()
  ownerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  ownerName?: string;

  @IsOptional()
  @IsIn(DOCK_REF_TYPES, { message: `关联单据类型必须是 ${DOCK_REF_TYPES.join(' / ')}` })
  refType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  refNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}

export class UpdateDockAppointmentDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: '预约标题不能为空' })
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '预约日期格式必须为 YYYY-MM-DD' })
  appointmentDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  timeSlot?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  gate?: string;

  @IsOptional()
  @IsIn(DOCK_APPOINTMENT_KINDS, { message: `作业类型必须是 ${DOCK_APPOINTMENT_KINDS.join(' / ')}` })
  kind?: DockAppointmentKind;

  @IsOptional()
  @IsString()
  ownerUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  ownerName?: string;

  @IsOptional()
  @IsIn(DOCK_REF_TYPES, { message: `关联单据类型必须是 ${DOCK_REF_TYPES.join(' / ')}` })
  refType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  refNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}

export class TransitionDockAppointmentDto {
  @IsIn(DOCK_APPOINTMENT_STATUSES, {
    message: `目标状态必须是 ${DOCK_APPOINTMENT_STATUSES.join(' / ')}`,
  })
  status!: DockAppointmentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;
}
