import { Injectable } from '@nestjs/common';
import { CircuitBreaker } from './circuit-breaker.js';

/** Body of POST /internal/v1/notifications (architecture 6.2). */
export interface NoticePayload {
  request_id: string;
  notification_type: string;
  occurred_at: string;
  reference_type: string;
  reference_id: string;
  asset_id?: string;
  recipient_user_id: string;
  recipient_email: string;
  recipient_name: string;
  data: Record<string, unknown>;
}

/**
 * `delivered`: Notification accepted it (202) or already had it (200).
 * `rejected`: 4xx, the request is invalid and retrying would not help.
 * Any thrown error (timeout, refused, 5xx, circuit open) means "retry later".
 */
export type SendResult = 'delivered' | 'rejected';

export interface NotificationClient {
  send(payload: NoticePayload): Promise<SendResult>;
}

export const NOTIFICATION_CLIENT = Symbol('NOTIFICATION_CLIENT');

@Injectable()
export class HttpNotificationClient implements NotificationClient {
  private readonly breaker = new CircuitBreaker();
  private readonly baseUrl =
    process.env.NOTIFICATION_SERVICE_URL ?? 'http://localhost:3003';

  send(payload: NoticePayload): Promise<SendResult> {
    return this.breaker.exec(async () => {
      const res = await fetch(`${this.baseUrl}/internal/v1/notifications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Key': process.env.INTERNAL_API_KEY ?? '',
          'X-Request-Id': payload.request_id,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(2000),
      });
      if (res.status === 200 || res.status === 202) return 'delivered';
      if (res.status >= 400 && res.status < 500) return 'rejected';
      throw new Error(`notification-service ${res.status}`);
    });
  }
}

/** Records what would be sent. `down = true` simulates Notification Service unavailable. */
export class FakeNotificationClient implements NotificationClient {
  readonly sent: NoticePayload[] = [];
  down = false;

  send(payload: NoticePayload): Promise<SendResult> {
    if (this.down) return Promise.reject(new Error('connection refused'));
    if (!this.sent.some((p) => p.request_id === payload.request_id)) {
      this.sent.push(payload);
    }
    return Promise.resolve('delivered');
  }
}
