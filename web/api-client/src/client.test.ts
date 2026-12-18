import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApiClient, formatMoney, isProblem, newIdempotencyKey, type ApiClient } from './index.ts'

const BASE_URL = 'http://localhost/api'

function jsonResponse(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': contentType } })
}

function stubFetch(response: () => Response) {
  const fetch = vi.fn((input: Request) => Promise.resolve(input).then(() => response()))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('createApiClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the bearer token from getToken on every request', async () => {
    const fetch = stubFetch(() => jsonResponse(200, { accounts: [] }))
    const client = createApiClient({ baseUrl: BASE_URL, getToken: () => 'token-1' })

    await client.GET('/accounts')
    await client.GET('/accounts/{accountId}/history', { params: { path: { accountId: 'acc-7' } } })

    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [request] of fetch.mock.calls) {
      expect(request.headers.get('Authorization')).toBe('Bearer token-1')
    }
    expect(fetch.mock.calls[1][0].url).toBe('http://localhost/api/accounts/acc-7/history')
  })

  it('sends no Authorization header without a token', async () => {
    const fetch = stubFetch(() => jsonResponse(200, { accounts: [] }))
    const client = createApiClient({ baseUrl: BASE_URL, getToken: async () => undefined })

    await client.GET('/accounts')

    expect(fetch.mock.calls[0][0].headers.has('Authorization')).toBe(false)
  })

  it('sends the Idempotency-Key and the body on createTransfer', async () => {
    const transfer = {
      id: 'key-1',
      from: 'acc-7',
      to: 'acc-31',
      amount: 2500,
      status: 'COMPLETED',
      eventTime: 1797240600000,
    }
    const fetch = stubFetch(() => jsonResponse(201, transfer))
    const client = createApiClient({ baseUrl: BASE_URL, getToken: () => 'token-1' })

    const { data } = await client.POST('/accounts/{accountId}/transfers', {
      params: { path: { accountId: 'acc-7' }, header: { 'Idempotency-Key': 'key-1' } },
      body: { to: 'acc-31', amount: 2500 },
    })

    const request = fetch.mock.calls[0][0]
    expect(request.method).toBe('POST')
    expect(request.url).toBe('http://localhost/api/accounts/acc-7/transfers')
    expect(request.headers.get('Idempotency-Key')).toBe('key-1')
    expect(await request.json()).toEqual({ to: 'acc-31', amount: 2500 })
    expect(data).toEqual(transfer)
  })

  it('returns a problem response as a typed error with its code', async () => {
    stubFetch(() =>
      jsonResponse(
        409,
        { type: 'about:blank', title: 'Conflict', status: 409, code: 'IDEMPOTENCY_CONFLICT' },
        'application/problem+json',
      ),
    )
    const client = createApiClient({ baseUrl: BASE_URL, getToken: () => 'token-1' })

    const { data, error } = await client.POST('/accounts/{accountId}/transfers', {
      params: { path: { accountId: 'acc-7' }, header: { 'Idempotency-Key': 'key-1' } },
      body: { to: 'acc-31', amount: 2500 },
    })

    expect(data).toBeUndefined()
    expect(isProblem(error)).toBe(true)
    expect(error?.code).toBe('IDEMPOTENCY_CONFLICT')
  })

  it('makes the Idempotency-Key and the request fields required at compile time', () => {
    // Never called: `npm run build` (tsc) fails if any line marked @ts-expect-error compiles.
    const compileTimeChecks = async (client: ApiClient) => {
      await client.POST('/accounts/{accountId}/transfers', {
        // @ts-expect-error the Idempotency-Key header is required
        params: { path: { accountId: 'acc-7' } },
        body: { to: 'acc-31', amount: 2500 },
      })
      await client.POST('/accounts/{accountId}/transfers', {
        params: { path: { accountId: 'acc-7' }, header: { 'Idempotency-Key': 'key-1' } },
        // @ts-expect-error amount is required
        body: { to: 'acc-31' },
      })
      await client.POST('/accounts/{accountId}/transfers', {
        params: { path: { accountId: 'acc-7' }, header: { 'Idempotency-Key': 'key-1' } },
        // @ts-expect-error money is a number of minor units, not a string
        body: { to: 'acc-31', amount: '25.00' },
      })
    }
    expect(compileTimeChecks).toBeTypeOf('function')
  })
})

describe('isProblem', () => {
  it('accepts a problem and rejects anything else', () => {
    expect(isProblem({ type: 'about:blank', title: 'Gateway Timeout', status: 504, code: 'TIMEOUT' })).toBe(true)
    expect(isProblem({ title: 'Gateway Timeout', status: 504, code: 'SOMETHING_ELSE' })).toBe(false)
    expect(isProblem(new TypeError('Failed to fetch'))).toBe(false)
    expect(isProblem(null)).toBe(false)
  })
})

describe('newIdempotencyKey', () => {
  it('returns a fresh key in the client key grammar each time', () => {
    const first = newIdempotencyKey()
    expect(first).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(newIdempotencyKey()).not.toBe(first)
  })
})

describe('formatMoney', () => {
  it('formats minor units exactly, including negative and very large amounts', () => {
    expect(formatMoney(177800)).toBe('€1,778.00')
    expect(formatMoney(-3200)).toBe('-€32.00')
    expect(formatMoney(5)).toBe('€0.05')
    expect(formatMoney(0)).toBe('€0.00')
    expect(formatMoney(9007199254740991)).toBe('€90,071,992,547,409.91')
    expect(formatMoney(9007199254740899)).toBe('€90,071,992,547,408.99')
  })

  it('refuses values that are not whole minor units', () => {
    expect(() => formatMoney(2.5)).toThrow(RangeError)
    expect(() => formatMoney(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError)
  })
})
