import { ConflictException } from '@nestjs/common';

/**
 * The record changed after the operator's screen loaded it — someone else moved it
 * on, or it was cancelled. 409 + code STALE_STATE tells the UI to show the message
 * and reload, instead of treating it as bad input.
 */
export class StaleStateException extends ConflictException {
  constructor(message: string) {
    super({ statusCode: 409, code: 'STALE_STATE', message, error: 'Conflict' });
  }
}
