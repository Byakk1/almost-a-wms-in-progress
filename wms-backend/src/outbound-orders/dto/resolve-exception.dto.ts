import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export const RESOLVE_ACTIONS = [
  'RETRY',
  'CANCEL',
  'RESUME_SHIPPED',
  'CLAIM_CLOSED',
  'CREATE_RETURN',
] as const;
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number];

/**
 * Body for POST /outbound-exceptions/:id/resolve.
 * PRE_SHIP: RETRY (reset to PENDING) or CANCEL (admins only).
 * POST_SHIP: RESUME_SHIPPED (back to SHIPPED), CLAIM_CLOSED (admins only, optional claimAmount → SIGNED),
 * or CREATE_RETURN (create linked ReturnOrder + move order to SIGNED).
 */
export class ResolveExceptionDto {
  @IsIn(RESOLVE_ACTIONS, {
    message: '请选择处理方式：RETRY / CANCEL / RESUME_SHIPPED / CLAIM_CLOSED / CREATE_RETURN',
  })
  action!: ResolveAction;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '处理说明最多 500 字' })
  resolution?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: '理赔金额必须为数字' })
  @Min(0, { message: '理赔金额不能为负数' })
  claimAmount?: number;
}
