import { QueryClient } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import openApiDocument from '../../../api/src/main/resources/openapi.yaml?raw'
import { App } from './App.tsx'
import { AppProviders } from './AppProviders.tsx'

// The default example of listAccounts, read from the OpenAPI document, as the mock serves it.
const accountsExample = parse(openApiDocument).paths['/accounts'].get.responses['200'].content['application/json']
  .examples.default.value

function stubFetch(status: number, body: unknown, contentType = 'application/json') {
  const fetch = vi.fn(async (request: Request) => {
    void request
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': contentType } })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function renderApp() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AppProviders queryClient={queryClient}>
      <App />
    </AppProviders>,
  )
}

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the brand and the heading', () => {
    stubFetch(200, accountsExample)
    renderApp()

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Your money, provably right')
    expect(screen.getByText('Glass Vault')).toBeInTheDocument()
  })

  it('loads the accounts through the generated client and shows their balances', async () => {
    const fetch = stubFetch(200, accountsExample)
    renderApp()

    expect(screen.getByRole('status')).toHaveTextContent('Loading your accounts')

    const first = await screen.findByRole('listitem', { name: 'acc-7' })
    expect(within(first).getByText('€1,778.00')).toBeInTheDocument() // available
    expect(within(first).getByText('€1,903.00')).toBeInTheDocument() // booked
    expect(within(first).getByText('€125.00')).toBeInTheDocument() // reserved

    const second = screen.getByRole('listitem', { name: 'acc-12' })
    expect(within(second).getAllByText('-€32.00')).toHaveLength(2) // available and booked, in its overdraft

    const request = fetch.mock.calls[0][0]
    expect(new URL(request.url).pathname).toBe('/api/accounts')
    expect(request.headers.get('Authorization')).toBe('Bearer dev-token')
  })

  it('shows the problem title when the API answers with a problem', async () => {
    stubFetch(
      503,
      { type: 'about:blank', title: 'Service Unavailable', status: 503, code: 'SHARD_UNAVAILABLE' },
      'application/problem+json',
    )
    renderApp()

    expect(await screen.findByRole('alert')).toHaveTextContent('Service Unavailable')
  })
})
