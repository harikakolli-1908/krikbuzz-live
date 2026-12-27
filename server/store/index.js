import { createMemoryStore } from './memory.js';
import { createPostgresStore } from './postgres.js';

export async function createStore(config) {
  if (config.databaseUrl) return createPostgresStore(config.databaseUrl);
  if (config.onVercel) console.warn('DATABASE_URL is not set: data is per-instance and will be lost.');
  return createMemoryStore();
}
