import { approves, clean } from './intent.ts'

type Context = { pending?: 'place' | 'extra' | 'cancel', stale: boolean, lastOrder?: string }
type Route =
  | { kind: 'reset' | 'decline' | 'approve' | 'review' | 'changed' | 'clarify' | 'cart' | 'preview' }
  | { kind: 'food', canAdd: boolean }
  | { kind: 'track' | 'cancel', id?: string }
  | { kind: 'edit', operation: 'remove' | 'swap' | 'more' | 'quantity' }

// Only user text and server-owned conversation metadata belong here.
export function routeIntent(message: string, context: Context): Route {
  const text = clean(message).replace(/[.!]+$/, '')
  if (/^(?:start over|reset chat|new request)$/.test(text)) return {kind:'reset'}
  if (/^(?:no|no thanks|stop|never mind|nevermind|cancel|decline)$/.test(text)) return {kind:'decline'}
  if (approves(message)) {
    if (context.stale) return {kind:'changed'}
    const target = text.includes('cancellation') ? 'cancel' : text.includes('high total') ? 'extra'
      : /\b(order|place)\b/.test(text) ? 'place' : context.pending
    return {kind:target && target===context.pending ? 'approve' : 'review'}
  }

  const cmd = text.replace(/^(?:(?:can|could|would) you )?(?:please )?/, '').replace(/[?]+$/, '').replace(/ please$/, '')
  if (/^(?:cart dikhao|mera cart dikhao|read back what i have added)$/.test(cmd)) return {kind:'cart'}
  if (/^(?:show (?:me )?|view |open |check |what(?:'s| is) in |where(?:'s| is) |how much is (?:in )?)?(?:my |the )?(?:cart|basket)(?: total)?$/.test(cmd)) return {kind:'cart'}
  if (/\b(?:don['’]?t|do not|never|no need to|shouldn['’]?t|not|stop)\b.*\b(?:add|remove|delete|swap|replace|change|make|place|order|cancel|buy|double)\b/.test(text)) return {kind:'decline'}

  // Reject compound or conditional actions before resolving any IDs.
  const action = /\b(?:remove|delete|swap|replace|change|add|buy|order|cancel|double|make it|set quantity|place|bring me|get me|send me|one more)\b/
  const conditional = /\b(?:if|unless|maybe|suppose|hypothetically|should i|can i|could i|how|why|what happens)\b/
  const clauses = text.split(/(?:\b(?:and|then|or|but)\b|[;,.!])\s*/)
  if (action.test(text) && (conditional.test(text) ||
    clauses.filter(part=>action.test(part) || /\b(?:confirm|check ?out)\b/.test(part)).length>1)) return {kind:'clarify'}

  // Keep original ID spelling. Never substitute lastOrder for an unrecognized reference.
  const raw = message.trim().replace(/^(?:(?:can|could|would) you )?(?:please )?/i,'').replace(/[.!?]+$/,'').replace(/ please$/i,'')
  const explicit = /^(track|cancel|where is|where's|status of|check status of|check status|order status) (?:order )?(ord_[\w-]+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.exec(raw)
  if (explicit) return {kind:explicit[1].toLowerCase()==='cancel'?'cancel':'track',id:explicit[2]}
  if (/^(?:cancel|track|where is|where's|status of|check status|order status|(?:what's|what is|show|check) (?:the |my )?order status)\b/.test(cmd)) {
    const known = /^(?:(?:cancel|track|check status)(?: (?:of )?(?:(?:my|the) )?(?:last )?order)?|(?:where is|where's|status of) (?:my |the )?(?:last )?order|(?:(?:what's|what is|show|check) )?(?:the |my )?order status)$/.test(cmd)
    return {kind:cmd.startsWith('cancel')?'cancel':'track',id:known?context.lastOrder:undefined}
  }
  if (/^(?:preview(?: my| the)?(?: order| cart)?|check ?out|order now|place order)$/.test(cmd)) return {kind:'preview'}
  const edit = cmd.replace(/^yes,? but /,'')
  if (/^(?:remove|delete)\b/.test(edit) && (/[?,;!]|\b(?:and|or|after|before|later|no|except|leave|tomorrow)\b/.test(edit) ||
    /\b(first|second|third|last)\b/.test(edit) && !/^(remove|delete) (the )?(first|second|third|last)( one| item)?( from (my |the )?cart)?$/.test(edit))) return {kind:'clarify'}
  if (/^make (it|that) (lighter|quicker|faster|spicier|milder)$/.test(edit)) return {kind:'food',canAdd:false}
  if (/^(?:remove|delete|swap|replace|(?:add )?(?:one|1) more|make (?:it|that)|set (?:it|quantity)|change (?:it|quantity)|double it)\b/.test(edit) && !/^swap for d\d{4}$/.test(edit)) {
    if (context.stale) return {kind:'changed'}
    return {kind:'edit',operation:/^(remove|delete)\b/.test(edit)?'remove':/^(swap|replace)\b/.test(edit)?'swap':/\bmore\b/.test(edit)?'more':'quantity'}
  }
  if (/^(?:hmm+|maybe|looks good|ok|okay|yes\b.*|sure|thanks|thank you)$/.test(text)) return {kind:'review'}
  if (/\b(?:remove|delete|cancel|swap|replace|order status)\b/.test(text) && !/^swap for d\d{4}$/.test(text)) return {kind:'clarify'}
  return {kind:'food',canAdd:/^(?:add|buy|order|get me|bring me|send me)\b/.test(cmd)}
}
