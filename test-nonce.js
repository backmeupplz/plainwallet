// Self-check for transaction nonces: nothing is paid twice, or replaced without asking, whatever the RPC leaves out and
// whatever the wallet's own list of sent transactions lacks. Against a fake node. Run: npm test
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { keccak256, parseTransaction, serializeTransaction, toHex } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'wxt/browser') return { url: 'data:text/javascript,export const browser = globalThis.browser', shortCircuit: true }
    if (specifier.startsWith('@/')) specifier = new URL(specifier.slice(2) + '.ts', import.meta.url).href
    if (['./wallet', './store', './describe'].includes(specifier)) specifier += '.ts'
    return next(specifier, context)
  },
})
const stored = {}
globalThis.browser = { storage: { local: { get: async (k) => (k ? { [k]: stored[k] } : { ...stored }), set: async (o) => void Object.assign(stored, o) }, session: { set: async () => {} } } }
const realSetTimeout = globalThis.setTimeout
let onPause = () => {} // the wallet waits a second for the node to catch up
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms === 1000 ? (onPause(), 1) : ms, ...args)

// The node: one transaction per nonce, replaced only for 10% more. `lag`: it doesn't show what waits, but still holds it.
let included, pool, mined, lag, lose, say, down
const rpcError = (message) => ({ error: { code: -32000, message } })
const node = {
  eth_getTransactionCount: () => { let n = mined; while (!lag && pool.has(n)) n++; return { result: toHex(n) } },
  eth_getTransactionByHash: ([hash]) => ({ result: (!lag && [...pool.values(), ...included].find((raw) => keccak256(raw) === hash) && { hash, type: '0x2' }) || null }),
  eth_getBlockByNumber: () => ({ result: { number: '0x1', baseFeePerGas: toHex(100), transactions: [], timestamp: '0x1' } }),
  eth_maxPriorityFeePerGas: () => ({ result: toHex(10) }),
  eth_sendRawTransaction: ([raw]) => {
    const tx = parseTransaction(raw), at = tx.nonce ?? 0, waiting = pool.get(at)
    if (at < mined) return rpcError('nonce too low')
    if (waiting === raw) return rpcError('already known')
    if (waiting && tx.maxFeePerGas * 10n < parseTransaction(waiting).maxFeePerGas * 11n) return rpcError('replacement transaction underpriced')
    pool.set(at, raw)
    return { result: keccak256(raw) }
  },
}
globalThis.fetch = async (_, init) => {
  const { id, method, params } = JSON.parse(init.body)
  await new Promise((r) => realSetTimeout(r, 1))
  if (down) throw new TypeError('fetch failed')
  const answer = node[method](params)
  if (method === 'eth_sendRawTransaction') {
    if (lose?.()) throw new TypeError('fetch failed')
    const said = say?.()
    if (said) return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...said.body }), { status: said.status ?? 200 })
  }
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...answer }))
}
const takes = node.eth_sendRawTransaction
const { broadcast, client, feeRefusal, mined: whenMined, nextNonce, refee, refusedAt, send, sendSigned, unsigned, verdict } = await import('./lib/chain.ts')
const account = mnemonicToAccount('test test test test test test test test test test test junk')
const net = { id: 1, name: 'Test', rpc: 'https://rpc.test', symbol: 'ETH' }
const pay = (to, fee = 1000n) => ({ request: { chainId: 1, type: 'eip1559', to: '0x' + to.repeat(40), value: 1n, gas: 21000n, maxFeePerGas: fee, maxPriorityFeePerGas: fee, nonce: 0 }, fee: 21000n * fee })
const go = (p) => send(net, account, p)
const waiting = () => [...pool].map(([n, raw]) => `${n}:${parseTransaction(raw).to[2]}`).sort().join(' ')
const list = () => (stored.sent ?? []).map(({ raw }) => parseTransaction(raw).to[2]).join('')
const reset = () => { pool = new Map(); included = []; mined = 0; lag = false; lose = say = undefined; down = false; onPause = () => {}; delete stored.sent; delete stored.offline }
const refused = async (p) => { try { await go(p) } catch (e) { return e } assert.fail('sent without asking') }

// Approved together: each gets its own nonce, whatever they pay.
reset()
await Promise.all([go(pay('a')), go(pay('b', 2000n)), go(pay('c'))])
assert.equal(waiting(), '0:a 1:b 2:c')

// The RPC doesn't show the first one yet: waited for, not replaced.
reset()
await go(pay('a'))
lag = true
onPause = () => { lag = false }
await go(pay('b', 2000n))
assert.equal(waiting(), '0:a 1:b')

// It never does: the user is asked, and agreeing replaces that very transaction, even if the RPC catches up meanwhile.
reset()
await go(pay('a'))
lag = true
const e = await refused(pay('b', 2000n))
assert.deepEqual([feeRefusal(e), refusedAt(e), waiting(), list()], ['replace', 0, '0:a', 'a'])
const agreed = await refee(net, pay('b', 2000n), refusedAt(e))
lag = false
await go(agreed)
assert.equal(waiting(), '0:b')
// ...and if the original was included first, the replacement is refused rather than sent next to it.
mined = 1; pool.clear()
assert.match((await refused(agreed)).details, /nonce too low/)
// A later refusal for fees alone still replaces the same one.
assert.equal((await refee(net, agreed)).replaces, 0)

// The reply is lost after the node took it: submitted, listed, sent once.
reset()
let once = true
lose = () => once && !(once = false)
assert.deepEqual(await go(pay('a')), { hash: keccak256(pool.get(0)) })
assert.deepEqual([waiting(), list()], ['0:a', 'a'])
// ...also when it's included before the second try ("nonce too low")
reset()
once = true
onPause = () => { mined = 1; included = [...pool.values()]; pool.clear() }
assert.equal((await go(pay('a'))).unsure, undefined)
assert.equal(list(), 'a')
// ...and when the node, or something in front of it, reports a timeout or outage as an answer of its own.
for (const said of [
  { body: { error: { code: -32603, message: 'upstream request timeout' } } }, { body: { error: { code: -32000, message: 'request timed out' } } },
  { status: 503, body: { error: { code: -32000, message: 'no healthy backend' } } }, { status: 408, body: {} }, { body: { error: { code: -32000, message: 'something odd' } } },
]) {
  reset()
  once = true
  say = () => once && !(once = false) && said
  assert.deepEqual(await go(pay('a')), { hash: keccak256(pool.get(0)) })
  await go(pay('b'))
  assert.equal(waiting(), '0:a 1:b')
}
// Never an answer: said so, not reported as sent, and kept in the list.
reset()
lose = () => (down = true)
const lost = await go(pay('a'))
assert.match(lost.unsure, /fetch failed/)
assert.deepEqual([lost.hash, list()], [keccak256(pool.get(0)), 'a'])
// ...the same when a first try got lost and never arrived, and the next one is refused.
reset()
node.eth_sendRawTransaction = () => rpcError('insufficient funds for gas * price + value')
once = true
lose = () => once && !(once = false)
assert.match((await go(pay('a'))).unsure, /insufficient funds/)
assert.equal(list(), 'a')
// Turned away for too many requests: tried again, and if that never works, it was never sent.
reset()
let calls = 0
node.eth_sendRawTransaction = (params) => (++calls < 3 ? { error: { code: -32005, message: 'limit exceeded' } } : takes(params))
await go(pay('a'))
assert.equal(waiting(), '0:a')
node.eth_sendRawTransaction = () => ({ error: { code: -32005, message: 'limit exceeded' } })
await assert.rejects(go(pay('b')))
assert.equal(list(), 'a')
// An empty answer still names the transaction.
node.eth_sendRawTransaction = (params) => (takes(params), {})
assert.equal((await go(pay('b'))).hash, keccak256(pool.get(1)))
node.eth_sendRawTransaction = takes
// Refused, though the node has it (something in between tried twice, or garbled the answer): found, not paid again.
for (const message of ['nonce too low', 'insufficient balance']) {
  reset()
  node.eth_sendRawTransaction = (params) => (takes(params), rpcError(message))
  assert.equal((await go(pay('a'))).unsure, undefined)
  assert.deepEqual([waiting(), list()], ['0:a', 'a'])
}
const words = {
  known: ['already known', 'AlreadyKnown: already known', 'known transaction: 0x12'],
  refused: ['nonce too low', 'intrinsic gas too low', 'internal error: insufficient funds', 'INTERNAL_ERROR: IntrinsicGas', 'INTERNAL_ERROR: could not replace existing tx', 'max initcode size exceeded', 'address already reserved', 'txpool is full', 'account limit exceeded', 'FeeTooLow, MaxFeePerGas too low',
    'ReplacementNotAllowed', 'in-flight transaction limit reached for delegated accounts', 'sender not an eoa', 'only replay-protected (EIP-155) transactions allowed over RPC', 'invalid sender', 'execution reverted', 'exceeds block gas limit'],
  limited: ['Too many request, try again later', 'over rate limit'],
  unclear: ['unknown transaction type', "invalid character '<' looking for beginning of value", 'invalid response from backend', 'load balancer: no response', 'request timed out', 'Internal error'],
}
for (const [message, is] of Object.entries(words).flatMap(([is, all]) => all.map((message) => [message, is]))) {
  reset()
  node.eth_sendRawTransaction = () => rpcError(message)
  await client(net).sendRawTransaction({ serializedTransaction: '0x02' }).then(() => assert.fail(), (e) => assert.equal(verdict(e), is, message))
}
node.eth_sendRawTransaction = takes

// A plain refusal still surfaces, and leaves nothing in the list; an entry that was already there stays.
reset()
mined = 1
const old = await account.signTransaction({ ...pay('a').request, nonce: 0 })
await assert.rejects(broadcast(net, old), /nonce too low/i)
assert.equal(list(), '')
stored.sent = [{ raw: old, network: 'Test', at: 0 }]
await assert.rejects(broadcast(net, old), /nonce too low/i)
assert.equal(list(), 'a')

// The list may be incomplete. Empty, with transactions from another device waiting: the RPC's count.
reset()
await go(pay('a')); await go(pay('b'))
delete stored.sent
await go(pay('c'))
assert.equal(waiting(), '0:a 1:b 2:c')
// ...missing one in the middle: still after all of them.
stored.sent = stored.sent.concat({ raw: pool.get(0), network: 'Test', at: 0 })
await go(pay('d'))
assert.equal(waiting(), '0:a 1:b 2:c 3:d')
assert.equal(feeRefusal({ details: 'FEE_TOO_LOW: could not replace existing tx' }), 'replace') // Erigon's words for it
// ...missing, and not shown by the RPC either: the node's own refusal names the nonce to ask about.
delete stored.sent
lag = true
assert.equal(refusedAt(await refused(pay('e'))), 0)
// ...with an entry past a gap the network knows nothing about: no transaction stuck behind the gap.
reset()
stored.sent = [{ raw: await account.signTransaction({ ...pay('a').request, nonce: 5 }), network: 'Test', at: 0 }]
await go(pay('b'))
assert.equal(waiting(), '0:b')

// Watch-only: an export that was never signed doesn't hold up the ones after it...
reset()
const { parseRequest, requestText } = await import('./lib/offline.ts')
stored.offline = [requestText({ from: account.address, transaction: serializeTransaction(unsigned(pay('b').request)) })]
assert.equal(await nextNonce(net, account.address), 0)
await go(pay('a'))
assert.equal(await nextNonce(net, account.address), 1)
// ...and a signed one doesn't take the place of another, however much it pays, but can be handed in twice.
const rival = await account.signTransaction(unsigned(pay('d', 5000n).request, 0))
await assert.rejects(sendSigned(net, rival), /already waiting at nonce 0/)
assert.deepEqual([waiting(), list()], ['0:a', 'a'])
assert.equal((await sendSigned(net, pool.get(0))).hash, keccak256(pool.get(0)))
lag = true // the RPC just doesn't show it
await assert.rejects(sendSigned(net, rival), /already waiting at nonce 0/)
await sendSigned(net, rival, { replaces: true }) // agreed to
assert.equal(waiting(), '0:d')
reset()
await go(pay('a'))
pool.clear(); stored.sent[0].at = 0
const finds = node.eth_getTransactionByHash
node.eth_getTransactionByHash = () => rpcError('over capacity') // can't tell whether the old one still waits
await assert.rejects(sendSigned(net, rival), /already waiting at nonce 0/)
node.eth_getTransactionByHash = finds // long gone from the network: its nonce is free again
await sendSigned(net, rival)
assert.equal(waiting(), '0:d')
// The agreement stays with the request on this device.
assert.equal(parseRequest(requestText({ from: account.address, replaces: true, transaction: serializeTransaction(unsigned(pay('a').request)) })).replaces, true)

// An RPC a block behind counts a nonce that was just used: waited for.
reset()
await go(pay('a'))
stored.sent[0].done = 'confirmed'; pool.clear()
onPause = () => { mined = 1 }
await go(pay('b'))
assert.equal(waiting(), '1:b')

// Replaced while it was waited for: viem answers with the other one's receipt, which must not confirm this one.
reset()
{
  const { hash: first } = await go(pay('a')), { hash: second } = await go({ ...pay('b', 2000n), replaces: 0 })
  const block = '0x' + '1'.repeat(64), tx = (hash, to) => ({ hash, type: '0x2', from: account.address, nonce: '0x0', to: '0x' + to.repeat(40), value: '0x1', input: '0x', gas: '0x5208', blockHash: block, blockNumber: '0x2', transactionIndex: '0x0' })
  let height = 1
  Object.assign(node, {
    eth_blockNumber: () => ({ result: toHex(height++) }),
    eth_getTransactionByHash: ([hash]) => ({ result: height < 3 && hash === first ? { ...tx(first, 'a'), blockHash: null, blockNumber: null } : hash === second ? tx(second, 'b') : null }),
    eth_getBlockByNumber: () => ({ result: { number: '0x2', hash: block, timestamp: '0x1', transactions: [tx(second, 'b')] } }),
    eth_getTransactionReceipt: ([hash]) => ({ result: hash === second ? { transactionHash: second, status: '0x1', blockHash: block, blockNumber: '0x2', transactionIndex: '0x0', logs: [], type: '0x2', from: account.address, to: tx(second, 'b').to, gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x1', contractAddress: null } : null }),
  })
  await Promise.all([whenMined(net, first), whenMined(net, second)])
  assert.deepEqual(stored.sent.map((x) => x.done), ['replaced', 'confirmed'])
}

// Other accounts, other chains, finished transactions and garbage in the list don't count.
reset()
const other = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 1 })
stored.sent = [
  { raw: await other.signTransaction({ ...pay('a').request }) }, { raw: await account.signTransaction({ ...pay('a').request, chainId: 10 }) },
  { raw: await account.signTransaction({ ...pay('a').request }), done: 'confirmed' }, { raw: '0x1234' },
]
onPause = () => assert.fail('waited for a transaction that isn’t in the way')
await go(pay('b'))
assert.equal(waiting(), '0:b')
console.log('nonce ok')
process.exit(0) // a lookup's time limit may still be running
