import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Body for POST /outbound-orders/:id/ship. Both fields are optional here because an
 * imported order may already carry them; the service decides what is missing after
 * falling back to the stored values, and checks a supplied carrier against the
 * carrier list (GET /outbound-orders/carriers).
 */
export class ShipOutboundDto {
  @IsOptional()
  @IsString({ message: '承运商必须是文本' })
  @MaxLength(100, { message: '承运商最多 100 个字符' })
  carrier?: string;

  @IsOptional()
  @IsString({ message: '跟踪号必须是文本' })
  @MaxLength(100, { message: '跟踪号最多 100 个字符' })
  trackingNo?: string;
}
