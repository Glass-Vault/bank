const sections = ['Account lookup', 'Review queue', 'Chaos panel', 'Replay viewer']

export function App() {
  return (
    <div className="console">
      <aside className="sidebar">
        <div className="brand">Glass Vault</div>
        <div className="brand-sub">Back office</div>
        <nav aria-label="Sections">
          <ul>
            {sections.map((section) => (
              <li key={section}>{section}</li>
            ))}
          </ul>
        </nav>
      </aside>
      <main className="content">
        <h1>Back office</h1>
        <p className="placeholder">Staff tools will appear here. Pick a section once its page is ready.</p>
      </main>
    </div>
  )
}
