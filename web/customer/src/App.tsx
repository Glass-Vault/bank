import { AccountsPlaceholder } from './AccountsPlaceholder.tsx'

export function App() {
  return (
    <div className="app">
      <header className="app-header">
        <span className="brand">Glass Vault</span>
      </header>
      <main className="app-main">
        <h1>Your money, provably right</h1>
        <AccountsPlaceholder />
      </main>
      <footer className="app-footer">A demo bank with a fictional brand. No real money, fake data only.</footer>
    </div>
  )
}
