process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/wakago_test';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test';
process.env.PHONE_HASH_PEPPER ??= 'test-pepper';
process.env.PHONE_ENC_KEY ??= '1'.repeat(64);
process.env.DEV_MODE = 'true';
process.env.RUN_SCHEDULERS = 'false';
// providers run in mock mode during tests
delete process.env.GEMINI_API_KEY;
delete process.env.GROQ_API_KEY;
delete process.env.WHATSAPP_TOKEN;
delete process.env.AT_API_KEY;
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';
process.env.OTP_IP_LIMIT = '1000';
process.env.OTP_DAILY_BUDGET = '1000';
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.WHATSAPP_PROVIDER;
