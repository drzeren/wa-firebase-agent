import { EventEmitter } from 'node:events';
import type { RealtimeEvent, RealtimeEventType } from '../types/models.js';

export class RealtimeBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  publish<T>(type: RealtimeEventType, payload: T): void {
    const event: RealtimeEvent<T> = {
      type,
      payload,
      timestamp: Date.now(),
    };
    this.emitter.emit('event', event);
  }

  subscribe(listener: (event: RealtimeEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => {
      this.emitter.off('event', listener);
    };
  }
}
