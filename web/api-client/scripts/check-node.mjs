// Stops `npm run mock` early on a Node version Prism does not support.
// Prism (@stoplight/prism-cli) declares "node": ">=24.18.0" and fails in odd ways below it.
const REQUIRED = [24, 18, 0]

const current = process.versions.node.split('.').map(Number)
const tooOld = REQUIRED.some((part, i) => {
  const same = REQUIRED.slice(0, i).every((p, j) => p === current[j])
  return same && current[i] < part
})

if (tooOld) {
  console.error(
    [
      `The mock server (Prism) needs Node ${REQUIRED.join('.')} or newer; this is Node ${process.versions.node}.`,
      'Run it with Docker instead, which works with any Node version:',
      '',
      '  docker compose --profile mock up -d api-mock',
      '',
      'or upgrade Node to 24.18 or newer.',
    ].join('\n'),
  )
  process.exit(1)
}
