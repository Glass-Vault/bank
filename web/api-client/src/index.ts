// Typed client for the Glass Vault API. The types come from schema.ts, which is generated from
// api/src/main/resources/openapi.yaml by `npm run generate:api`; never edit schema.ts by hand.
import createClient, { type Client } from 'openapi-fetch'
import createQueryHooks from 'openapi-react-query'
import type { components, paths } from './schema.ts'

export type { components, paths } from './schema.ts'

type Schemas = components['schemas']
export type Account = Schemas['Account']
export type AccountList = Schemas['AccountList']
export type Transfer = Schemas['Transfer']
export type TransferRequest = Schemas['TransferRequest']
export type TransferStatus = Schemas['TransferStatus']
export type ReasonCode = Schemas['ReasonCode']
export type HistoryPage = Schemas['HistoryPage']
export type HistoryItem = Schemas['HistoryItem']
export type Problem = Schemas['Problem']
export type ProblemCode = Schemas['ProblemCode']

export type ApiClient = Client<paths>

export interface ApiClientOptions {
  /** An absolute URL, such as `${window.location.origin}/api`. */
  baseUrl: string
  /** The caller's access token, sent as a bearer token on every request. */
  getToken: () => string | undefined | Promise<string | undefined>
  /** Defaults to the global fetch, looked up on every request so tests can stub it. */
  fetch?: (input: Request) => Promise<Response>
}

export function createApiClient({ baseUrl, getToken, fetch }: ApiClientOptions): ApiClient {
  const client = createClient<paths>({
    baseUrl,
    fetch: fetch ?? ((input) => globalThis.fetch(input)),
  })
  client.use({
    async onRequest({ request }) {
      const token = await getToken()
      if (token) {
        request.headers.set('Authorization', `Bearer ${token}`)
      }
      return request
    },
  })
  return client
}

/** TanStack Query hooks over a client: `hooks.useQuery('get', '/accounts')`. */
export function createApiHooks(client: ApiClient) {
  return createQueryHooks(client)
}

/**
 * A new client key for one payment attempt. Create it once, when the customer reaches the
 * review step, and send the same key on every retry of that attempt (DR-004).
 */
export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

const PROBLEM_CODES: ReadonlySet<string> = new Set<ProblemCode>([
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'NOT_FOUND',
  'IDEMPOTENCY_CONFLICT',
  'SHARD_UNAVAILABLE',
  'TIMEOUT',
  'INTERNAL',
])

/** True for an API problem, as opposed to a network failure or another thrown value. */
export function isProblem(value: unknown): value is Problem {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { code, status, title } = value as Record<string, unknown>
  return typeof code === 'string' && PROBLEM_CODES.has(code) && typeof status === 'number' && typeof title === 'string'
}

/** The bank's single currency (DR-004). Amounts carry no currency code, so the apps use this. */
export const CURRENCY = 'EUR'
const MINOR_UNITS_PER_MAJOR = 100

/**
 * Formats an amount in minor units, such as -3200 as "-€32.00". The amount is split with
 * integer arithmetic and passed to Intl as a decimal string, so no floating-point value is used.
 */
export function formatMoney(minorUnits: number, locale = 'en-IE'): string {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new RangeError(`Not an amount in minor units: ${minorUnits}`)
  }
  const sign = minorUnits < 0 ? '-' : ''
  const abs = Math.abs(minorUnits)
  const rest = abs % MINOR_UNITS_PER_MAJOR
  // abs - rest is an exact multiple of 100, so the division is exact even near 2^53.
  const whole = (abs - rest) / MINOR_UNITS_PER_MAJOR
  const fraction = String(rest).padStart(2, '0')
  const decimal = `${sign}${whole}.${fraction}` as Intl.StringNumericLiteral
  return new Intl.NumberFormat(locale, { style: 'currency', currency: CURRENCY }).format(decimal)
}
