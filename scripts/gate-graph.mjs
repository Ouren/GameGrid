// The local gate's steps as a dependency graph (scripts/gate.mjs builds it). A step starts as soon as every step it needs
// has passed; steps that need nothing from each other run together. A step that fails marks only the steps that need it
// as "not run", so one gate names every failure that does not hide behind another. Nothing here starts a process:
// a node's `run` does, so this file can be tested with plain functions.
import { AsyncLocalStorage } from 'node:async_hooks'

/** The node a piece of code is running for, so that its output can go to that node's own log. Undefined outside a parallel graph. */
export const stepContext = new AsyncLocalStorage()

/**
 * `needs`: steps that must have passed. `after`: steps that must have finished, however they ended (a step that must run
 * alone, or must still run when another one failed).
 * @typedef {{ id: string, needs?: string[], after?: string[], run: () => Promise<unknown> }} GateNode
 * @typedef {{ status: 'passed' | 'failed' | 'not run', ms: number, reason: string | null }} Outcome
 */

/** Throws for a graph that can never finish: a repeated id, a need that names no node, or a cycle. */
export function checkGraph(nodes) {
  const ids = new Set()
  for (const n of nodes) {
    if (ids.has(n.id)) throw new Error(`gate graph: "${n.id}" appears twice`)
    ids.add(n.id)
  }
  for (const n of nodes) {
    for (const need of [...(n.needs ?? []), ...(n.after ?? [])]) if (!ids.has(need)) throw new Error(`gate graph: "${n.id}" needs "${need}", which is not a step`)
  }
  const state = new Map()
  const visit = (id, trail) => {
    if (state.get(id) === 'done') return
    if (state.get(id) === 'open') throw new Error(`gate graph: a cycle through ${[...trail, id].join(' -> ')}`)
    state.set(id, 'open')
    const node = nodes.find((n) => n.id === id)
    for (const need of [...(node.needs ?? []), ...(node.after ?? [])]) visit(need, [...trail, id])
    state.set(id, 'done')
  }
  for (const n of nodes) visit(n.id, [])
}

/**
 * Runs the nodes. `nodes` are in the old, one-after-another order.
 * @param {GateNode[]} nodes
 * @param {object} [options]
 * @param {boolean} [options.serial] the old order: one at a time, stopping at the first failure
 * @param {() => boolean} [options.stop] true once the run was interrupted: nothing more is started
 * @param {(node: GateNode) => void} [options.onStart]
 * @param {(node: GateNode, outcome: Outcome) => void} [options.onEnd]
 * @param {() => number} [options.now]
 * @returns {Promise<Map<string, Outcome>>} an outcome for every node
 */
export async function runGraph(nodes, { serial = false, stop = () => false, onStart = () => {}, onEnd = () => {}, now = Date.now } = {}) {
  checkGraph(nodes)
  /** @type {Map<string, Outcome>} */
  const outcomes = new Map()
  const waiting = [...nodes]
  const running = new Map()
  let firstFailure = null

  const settle = (node, outcome) => {
    outcomes.set(node.id, outcome)
    onEnd(node, outcome)
  }
  // Not ready: a need that has not passed yet, or a step it must follow that has not finished.
  const unmet = (node) => (node.needs ?? []).find((need) => outcomes.get(need)?.status !== 'passed') ?? (node.after ?? []).find((a) => !outcomes.has(a))

  while (waiting.length || running.size) {
    // Steps that can no longer run, because something they need failed or did not run, or the run stopped.
    for (let i = 0; i < waiting.length; ) {
      const node = waiting[i]
      const bad = (node.needs ?? []).find((need) => outcomes.has(need) && outcomes.get(need).status !== 'passed')
      const reason = stop() ? 'interrupted' : serial && firstFailure ? `stopped after ${firstFailure}` : bad ? `needs ${bad}` : null
      if (reason) {
        waiting.splice(i, 1)
        settle(node, { status: 'not run', ms: 0, reason })
      } else i++
    }
    // Steps that can start now. One at a time in serial mode, and then only the first one in the old order.
    for (let i = 0; i < waiting.length && (!serial || running.size === 0); ) {
      const node = waiting[i]
      // In serial mode the order of the list is the order of the old gate, whatever the nodes need.
      if (!serial && unmet(node) !== undefined) {
        i++
        continue
      }
      waiting.splice(i, 1)
      onStart(node)
      const started = now()
      running.set(
        node.id,
        stepContext.run({ id: node.id }, async () => {
          let outcome
          try {
            await node.run()
            outcome = { status: 'passed', ms: now() - started, reason: null }
          } catch (e) {
            outcome = { status: 'failed', ms: now() - started, reason: e instanceof Error ? e.message : String(e) }
            firstFailure ??= node.id
          }
          running.delete(node.id)
          settle(node, outcome)
        }),
      )
      if (serial) break
    }
    if (running.size) await Promise.race(running.values())
    else if (waiting.length && !stop()) {
      // Cannot happen after checkGraph: every waiting step either has a failed need or waits for a running one.
      throw new Error(`gate graph: stuck with ${waiting.map((n) => n.id).join(', ')}`)
    }
  }
  return outcomes
}

/**
 * What the graph's end means: only a run in which every node passed is a pass. A node that did not run is never one.
 * @returns {{ ok: boolean, failed: { id: string, reason: string | null }[], notRun: { id: string, reason: string | null }[] }}
 */
export function verdict(nodes, outcomes) {
  const failed = []
  const notRun = []
  for (const n of nodes) {
    const o = outcomes.get(n.id)
    if (!o) notRun.push({ id: n.id, reason: 'never scheduled' })
    else if (o.status === 'failed') failed.push({ id: n.id, reason: o.reason })
    else if (o.status === 'not run') notRun.push({ id: n.id, reason: o.reason })
  }
  return { ok: failed.length === 0 && notRun.length === 0, failed, notRun }
}

/** One line for the end of a failed run: every failure, and every step that did not run with the reason. */
export function describeVerdict({ failed, notRun }) {
  const parts = []
  if (failed.length) parts.push(`failed: ${failed.map((f) => f.id).join(', ')}`)
  if (notRun.length) parts.push(`not run: ${notRun.map((n) => `${n.id} (${n.reason})`).join(', ')}`)
  return parts.join('; ')
}
