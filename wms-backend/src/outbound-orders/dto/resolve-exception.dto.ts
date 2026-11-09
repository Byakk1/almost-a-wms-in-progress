import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const RESOLVE_ACTIONS = ['RETRY', 'CANCEL'] as const;
export type ResolveAction = (typeof RESOLVE_ACTIONS)[number];

/**
 * Body for POST /outbound-exceptions/:id/resolve. RETRY sends the order back to
 * 待分配 to start over; CANCEL abandons it (admins only — checked in the service,
 * because the route also admits OPERATOR).
 */
export class ResolveExceptionDto {
  @IsIn(RESOLVE_ACTIONS, { message: '请选择处理方式：RETRY（重试）或 CANCEL（取消订单）' })
  action!: ResolveAction;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '处理说明最多 500 字' })
  resolution?: string;
}
