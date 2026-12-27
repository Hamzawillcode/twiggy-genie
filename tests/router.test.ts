import { test } from 'node:test'
import assert from 'node:assert/strict'
import { routeIntent } from '../src/router.ts'

const current = {stale:false,lastOrder:'ord_previous'}

test('approval is scoped to one pending action and revision',()=>{
  for (const pending of ['place','extra','cancel'] as const) {
    const context = {...current,pending}
    assert.equal(routeIntent('yes',context).kind,'approve')
    assert.equal(routeIntent('yes',{...context,stale:true}).kind,'changed')
    for (const [message,target] of Object.entries({'confirm order':'place','confirm high total':'extra','confirm cancellation':'cancel'})) {
      assert.equal(routeIntent(message,context).kind,target===pending?'approve':'review')
    }
  }
  assert.equal(routeIntent('yes',current).kind,'review')
})

test('cart and tracking paraphrases resolve separate objects',()=>{
  for (const text of ['Where is my cart?', 'show me my basket','How much is in my cart?']) {
    assert.equal(routeIntent(text,current).kind,'cart')
  }
  for (const text of ['Where is my order?', 'What is my order status?', 'Track order']) {
    assert.deepEqual(routeIntent(text,current),{kind:'track',id:'ord_previous'})
  }
})

test('explicit order references never silently fall back to last order',()=>{
  assert.deepEqual(routeIntent('cancel order ord_Ab-12',current),{kind:'cancel',id:'ord_Ab-12'})
  for (const text of ['cancel order 123','cancel ord_A ord_B','cancel order #999','track ABC']) {
    const result = routeIntent(text,current)
    assert.ok((result.kind==='cancel' || result.kind==='track') && result.id===undefined)
  }
})

test('mentions of purchase verbs in questions cannot authorize adding dishes',()=>{
  assert.deepEqual(routeIntent('Did I order D0001?',current),{kind:'food',canAdd:false})
  assert.deepEqual(routeIntent('Please order D0001',current),{kind:'food',canAdd:true})
})

test('an edit with conditional consent changes quantity only',()=>{
  assert.deepEqual(routeIntent('Yes but make it two',{...current,pending:'place'}),{kind:'edit',operation:'quantity'})
  for (const text of ['what happens if I remove it?', 'please don’t ever remove it','remove it and place order','maybe remove the first one']) {
    assert.ok(['decline','clarify'].includes(routeIntent(text,current).kind),text)
  }
})
