import { SetMetadata } from '@nestjs/common';

export const HUMAN_SESSION_ONLY_KEY = 'humanSessionOnly';

/**
 * Restricts a controller or handler to authenticated human JWT sessions,
 * rejecting machine-identity API keys (`X-API-Key` / `Authorization: ApiKey`).
 */
export const HumanSessionOnly = () => SetMetadata(HUMAN_SESSION_ONLY_KEY, true);
