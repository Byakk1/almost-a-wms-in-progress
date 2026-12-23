import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class UpdateSystemModulesDto {
  @IsOptional()
  @IsBoolean()
  billingEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  fbaTransitEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  returnsVasEnabled?: boolean;

  /**
   * Optional explicit customerId to bind as the 1PL internal owner when
   * billingEnabled is false. Omit to auto-provision/reuse SELF.
   */
  @IsOptional()
  @IsString()
  defaultCustomerId?: string | null;

  /**
   * Explicitly mark first-login 2-choice setup as completed even when keeping
   * all 3 modules enabled (3PL full mode).
   */
  @IsOptional()
  @IsBoolean()
  markSetupCompleted?: boolean;
}
