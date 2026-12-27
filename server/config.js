export function loadConfig(env = process.env) {
  const onVercel = Boolean(env.VERCEL);
  const config = {
    onVercel,
    databaseUrl: env.DATABASE_URL || env.POSTGRES_URL || '',
    redisUrl: env.REDIS_URL || env.KV_URL || '',
    jwtSecret: env.JWT_SECRET || (onVercel ? '' : 'local-dev-secret-change-me'),
    // Local defaults only. On Vercel you must set both yourself.
    adminEmail: (env.ADMIN_EMAIL || (onVercel ? '' : 'admin@krikbuzz.local')).toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD || (onVercel ? '' : 'admin12345'),
    ballIntervalMs: Number(env.BALL_INTERVAL_MS) || 2500,
    llm: {
      apiKey: env.LLM_API_KEY || env.AI_GATEWAY_API_KEY || '',
      baseUrl: (env.LLM_BASE_URL || 'https://ai-gateway.vercel.sh/v1').replace(/\/$/, ''),
      model: env.LLM_MODEL || 'openai/gpt-oss-120b',
      disabled: env.LLM_DISABLED === '1',
    },
  };
  return config;
}
