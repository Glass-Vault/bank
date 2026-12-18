import { createApiClient, createApiHooks } from '@glass-vault/api-client'

// A fixed token until Keycloak login lands (C5). The mock only checks that one is sent.
const DEV_TOKEN = 'dev-token'

// The app always calls /api on its own origin. In development, Vite proxies it to the mock
// server or to the real api (see vite.config.ts).
export const apiClient = createApiClient({
  baseUrl: `${window.location.origin}/api`,
  getToken: () => DEV_TOKEN,
})

export const api = createApiHooks(apiClient)
