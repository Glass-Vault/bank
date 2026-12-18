import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

export function AppProviders({ children, queryClient }: { children: ReactNode; queryClient?: QueryClient }) {
  const [defaultClient] = useState(() => new QueryClient())
  return <QueryClientProvider client={queryClient ?? defaultClient}>{children}</QueryClientProvider>
}
