import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from './App.tsx'
import { AppProviders } from './AppProviders.tsx'

describe('App', () => {
  it('renders the placeholder page', () => {
    render(
      <AppProviders>
        <App />
      </AppProviders>,
    )

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Your money, provably right')
    expect(screen.getByText('Glass Vault')).toBeInTheDocument()
  })
})
