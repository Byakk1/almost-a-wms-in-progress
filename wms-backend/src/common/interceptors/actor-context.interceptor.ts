import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { runAsActor } from '../actor-context';

/**
 * Opens the acting-user scope (see actor-context.ts) around every authenticated
 * request. Interceptors run after JwtAuthGuard, so req.user is hydrated from
 * the live User row (role, warehouseId, email). @Public() routes have none and
 * run with no actor.
 */
@Injectable()
export class ActorContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.switchToHttp().getRequest()?.user as
      | { sub?: string; email?: string; role?: string; warehouseId?: string | null; customerId?: string | null }
      | undefined;
    if (!user?.sub) return next.handle();

    const actor = {
      sub: user.sub,
      email: user.email,
      role: user.role,
      warehouseId: user.warehouseId ?? null,
      customerId: user.customerId ?? null,
    };
    // next.handle() must be called inside the scope: that call is where Nest
    // captures the async context the route handler will run in.
    return new Observable((subscriber) => runAsActor(actor, () => next.handle().subscribe(subscriber)));
  }
}
