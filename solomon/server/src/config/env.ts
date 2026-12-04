/**
 * env.ts — Centralised process.env reads.
 * All environment variable access for the server should be sourced from here.
 * Provides typed, named exports with documented defaults.
 *
 * Usage: import { config } from '../config/env.js';
 *
 * Note: dotenv must be loaded before this module is imported.
 * The server entry point (index.ts) calls `import 'dotenv/config'` first.
 */

export const config = {
  port:              parseInt(process.env.PORT ?? '3001', 10),
  solomonMode:       process.env.SOLOMON_MODE ?? 'local',
  solomonProvider:   process.env.SOLOMON_PROVIDER ?? 'local',
  solomonProviders:  process.env.SOLOMON_PROVIDERS ?? '',
  anthropicApiKey:   process.env.ANTHROPIC_API_KEY ?? '',
  openaiApiKey:      process.env.OPENAI_API_KEY ?? '',
  anthropicModel:    process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6',
  openaiModel:       process.env.OPENAI_MODEL ?? 'gpt-5.6-sol',
  licenseMode:       process.env.SOLOMON_LICENSE_MODE ?? '',
  webSearchEnabled:  process.env.SOLOMON_WEB_SEARCH_ENABLED === 'true',
  searchApiProvider: process.env.SEARCH_API_PROVIDER ?? 'tavily',
  searchApiKey:      process.env.SEARCH_API_KEY ?? '',
  operatorApiKey:    process.env.OPERATOR_API_KEY ?? '',
  corsOrigins:       (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:5174').split(','),
} as const;
