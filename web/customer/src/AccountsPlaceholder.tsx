import { formatMoney, isProblem } from '@glass-vault/api-client'
import { api } from './api.ts'

// Placeholder for D0.3: proves the app reaches the API through the generated client.
// A4 replaces it with the real home screen.
export function AccountsPlaceholder() {
  const { data, error, isPending } = api.useQuery('get', '/accounts')

  if (isPending) {
    return <p role="status">Loading your accounts…</p>
  }
  if (error) {
    return <p role="alert">{isProblem(error) ? error.title : 'The bank could not be reached.'}</p>
  }
  if (data.accounts.length === 0) {
    return <p className="placeholder">You have no accounts yet.</p>
  }

  return (
    <section aria-labelledby="accounts-heading">
      <h2 id="accounts-heading">Accounts</h2>
      <ul className="accounts">
        {data.accounts.map((account) => (
          <li key={account.id} className="account" aria-label={account.id}>
            <span className="account-id">{account.id}</span>
            <dl>
              <div>
                <dt>Available</dt>
                <dd>{formatMoney(account.available)}</dd>
              </div>
              <div>
                <dt>Booked</dt>
                <dd>{formatMoney(account.booked)}</dd>
              </div>
              <div>
                <dt>Reserved</dt>
                <dd>{formatMoney(account.reserved)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </section>
  )
}
