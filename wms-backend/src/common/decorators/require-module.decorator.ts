import { SetMetadata } from '@nestjs/common';

export type ToggleableModuleKey = 'billing' | 'fbaTransit' | 'returnsVas';

export interface RequireModuleMetadata {
  module: ToggleableModuleKey;
  /**
   * By default (false), closing a module blocks all write/mutation methods
   * (POST / PUT / PATCH / DELETE) while keeping GET read endpoints open so
   * historical records remain auditable. Set true only for entry portals
   * (such as external Customer Portal) that should also block GET access.
   */
  blockReads?: boolean;
}

export const REQUIRE_MODULE_KEY = 'cherry:require_module';

export const RequireModule = (
  module: ToggleableModuleKey,
  options?: { blockReads?: boolean },
) => SetMetadata(REQUIRE_MODULE_KEY, { module, blockReads: Boolean(options?.blockReads) } satisfies RequireModuleMetadata);
