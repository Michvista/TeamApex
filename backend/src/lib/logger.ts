import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: {
    // never log phone numbers or secrets
    paths: ['req.headers.authorization', '*.phone', '*.phoneNumber', '*.pin', '*.otp', 'phone', 'pin', 'otp'],
    censor: '[redacted]',
  },
  transport:
    env.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
});
