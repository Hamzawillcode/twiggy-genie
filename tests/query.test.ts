import assert from 'node:assert/strict'
import test from 'node:test'
import { restrictions } from '../src/intent.ts'
import { rewrite,extract,filters } from '../src/query.ts'
import type { Profile } from '../src/shared.ts'

const profile:Profile = {id:'guest',city:'Bengaluru',diet:'nonveg',email:null,allergens:[],budget:null,lat:13,lng:77,version:1,address:''}
test('cold query maps strict rupees, ETA, exclusions and spice into the validated schema',()=>{
  for(const contraction of ["I'm","I’m","I am"]) {
    const message='order something spicy under ₹300 that arrives in 30 minutes, no peanuts, '+contraction+' vegetarian'
    const limits=restrictions(profile,message)
    assert.equal(limits.unknown,false)
    const {food,preferences}=rewrite(message,undefined,undefined)
    const query=extract(profile,limits,food,limits.maxPaise!)
    assert.deepEqual(query,{city:'Bengaluru',max_price:299.99,max_eta_mins:30,dietary:'veg',
      excluded_allergens:['peanut'],spice_level:'spicy',cuisine:null,semantic_query:'spicy'})
    assert(!filters.safeParse({...query,tool:'place_order'}).success)
    const follow=rewrite('something cheaper',preferences,undefined)
    assert.equal(follow.food.spicy,true)
    assert.equal(follow.food.buy,false)
    assert.equal(follow.cheaper,true)
    assert.deepEqual(restrictions(profile,'under ₹600 within 60 minutes',limits),limits)
  }
})

test('multiple bounds intersect and under minutes is strict',()=>{
  const limits=restrictions(profile,'within 50 minutes, under 25 minutes, under ₹500, maximum 300')
  assert.equal(limits.maxMinutes,24)
  assert.equal(limits.maxPaise,30000)
})

test('preference changes do not leak into unrelated requests',()=>{
  const a=rewrite('something spicy that can fill stomach',undefined,undefined)
  const b=rewrite('suggest alternatives',a.preferences,undefined)
  assert(b.food.filling && b.food.spicy && !b.food.topic)
  const c=rewrite('light food that can quickly reach',b.preferences,undefined)
  assert(c.food.quick && c.food.light && !c.food.spicy && !c.food.topic)
  assert.equal(rewrite("i'm vegetarian, something spicy under ₹300",undefined,undefined).food.topic,'')
  assert.equal(rewrite('anything light under 250 that gets here fast',undefined,undefined).food.topic,'')
})

test('explicit price or ETA follow-ups keep prior topic without triggering cheaper-than-shown',()=>{
  const desserts=rewrite('find desserts',undefined,undefined)
  assert.equal(desserts.preferences.topic,'desserts')
  const under200=rewrite('under 200',desserts.preferences,{kind:'refine',topic:'',preference:'cheaper'})
  assert.equal(under200.refine,true)
  assert.equal(under200.cheaper,false)
  assert.equal(under200.constraintFollowUp,true)
  assert.equal(under200.food.topic,'desserts')
  const fast=rewrite('within 40 minutes',under200.preferences,undefined)
  assert.equal(fast.refine,true)
  assert.equal(fast.cheaper,false)
  assert.equal(fast.constraintFollowUp,true)
  assert.equal(fast.food.topic,'desserts')
})
