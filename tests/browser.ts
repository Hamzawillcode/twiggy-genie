import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

declare global {
  interface Window { chatStream?: Promise<string> }
}

const url = process.env.BASE_URL || 'http://127.0.0.1:3030'
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || (process.platform==='win32'?'chrome':undefined)})
mkdirSync('test-results',{recursive:true})
const problems:string[]=[]
async function freshSession() {
  const context = await browser.newContext({viewport:{width:1440,height:940}})
  const page = await context.newPage()
  page.on('pageerror',e=>problems.push(e.message))
  page.on('response',r=>{ if (r.status()>=400) problems.push(r.status()+' '+r.url()) })
  // Chrome may discard completed stream bodies before Playwright requests them.
  await page.addInitScript(()=>{
    const fetch = window.fetch.bind(window)
    window.fetch = async (...args) => {
      const response = await fetch(...args)
      if (new URL(response.url).pathname==='/api/chat') {
        window.chatStream=response.clone().text()
      }
      return response
    }
  })
  async function ask(message:string) {
    const received = page.waitForResponse(r=>new URL(r.url()).pathname==='/api/chat')
    await page.locator('#prompt').fill(message)
    await page.locator('#prompt').press('Enter')
    const response = await received
    assert.match(response.headers()['content-type'],/application\/x-ndjson/)
    await page.waitForSelector('#chat-form button:enabled')
    const stream = await page.evaluate(()=>window.chatStream)
    assert.ok(stream)
    const events = stream.trimEnd().split('\n').map(line=>JSON.parse(line))
    assert.equal(events.at(-1).type,'done')
    const streamed = events.filter(e=>e.type==='delta').map(e=>e.text).join('')
    assert.equal(streamed,events.at(-1).result.reply)
    assert.equal(await page.locator('#chat-log .bubble').last().textContent(),streamed)
    const trace = await page.locator('#chat-log details').last().innerText()
    const steps = events.filter(e=>e.type==='step').map(e=>e.name)
    assert.ok(steps.length && trace.includes(steps.join(' → ')))
    return {streamed,trace}
  }
  try {
    await page.goto(url,{waitUntil:'networkidle'})
    assert.equal(await page.locator('#count').innerText(),'0')
    if (await page.locator('#chat-open').isVisible()) await page.locator('#chat-open').click()
    const {trace,streamed} = await ask("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian")
    for (const step of ['search_restaurants','get_menu','filters','grounded_response']) assert.ok(trace.includes(step))
    assert.doesNotMatch(trace,/add_to_cart|place_order/)
    const matches = [...streamed.matchAll(/₹([\d.]+), (\d+) min, spice (\d+)\/5/g)]
    const options = await page.locator('#chat-log .options button').allTextContents()
    assert.ok(matches.length>0 && matches.length===options.length)
    assert.ok(matches.every(([,price,eta,spice])=>Number(price)<300 && Number(eta)<=30 && Number(spice)>=4))
    assert.equal(await page.locator('#count').innerText(),'0')
    await page.screenshot({path:'test-results/fresh-discovery.png'})
    const prices=matches.map(m=>Number(m[1]))
    const cheapest=Math.min(...prices)
    const cart = await ask('add the cheapest one to my cart')
    assert.match(cart.trace,/add_to_cart/)
    assert.doesNotMatch(cart.trace,/place_order/)
    assert.equal(await page.locator('#count').innerText(),'1')
    await page.screenshot({path:'test-results/fresh-cart.png'})
    if (await page.locator('#chat-close').isVisible()) await page.locator('#chat-close').click()
    await page.locator('#cart').click()
    await page.locator('#panel-content .dish').waitFor()
    const item=await page.locator('#panel-content .dish').innerText()
    assert.ok(options.some((option,i)=>prices[i]===cheapest && item.includes(option.replace(/^Add /,''))))
    assert.equal(await page.locator('#panel-content .total span').innerText(),'₹'+cheapest)
    console.log('PASS fresh browser context, streamed chat, visible retrieval, cheapest cart sync')
  } catch (error) {
    await page.screenshot({path:'test-results/fresh-failure.png'})
    throw error
  } finally { await context.close() }
}
try {
  await freshSession()
  for (const [width,height] of [[1440,940],[390,844]]) {
    const page = await browser.newPage({viewport:{width,height}})
    page.setDefaultTimeout(30000)
    page.on('pageerror',e=>problems.push(e.message))
    page.on('response',r=>{ if (r.status()>=400) problems.push(r.status()+' '+r.url()) })
    const click = async (name:string) => page.getByRole('button',{name,exact:true}).click()
    const see = async (value:RegExp) => {
      await page.waitForFunction(pattern=>new RegExp(pattern,'i').test(document.querySelector('#panel-title')?.textContent??''),value.source)
    }
    const find = async (selector:string, text:string) => {
      await page.locator(selector).fill(text)
      await page.locator(selector).press('Enter')
    }
    try {
      await page.goto(url,{waitUntil:'networkidle'})
      assert.equal(await page.locator('#restaurants .card').count(),18)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
      await page.screenshot({path:'test-results/home-'+width+'.png'})
      await page.locator('#account').click()
      await page.locator('select[name=diet]').selectOption('veg')
      await page.locator('input[value=peanut]').check()
      await click('Save preferences')
      await page.locator('#panel').waitFor({state:'hidden'})
      await find('#query','D0001')
      await page.locator('#restaurants .card').filter({hasText:'Chaat Hub 1'}).click()
      const line = page.locator('.dish').filter({hasText:'D0001'})
      await line.getByText('Add',{exact:true}).click()
      await page.getByRole('button',{name:/View cart ·/}).click()
      await click('Review order')
      await see(/review order/i)
      assert.match(await page.locator('#panel-content').innerText(),/₹343/)
      await page.screenshot({path:'test-results/review-'+width+'.png'})
      await click('Place order · ₹343')
      await see(/order placed/i)
      await click('Cancel order')
      await click('Confirm cancellation')
      await see(/order cancelled/i)
      await page.locator('#dismiss').click()
      await page.locator('#orders').click()
      await page.locator('.order').filter({hasText:'Cancelled'}).waitFor()
      await page.locator('#dismiss').click()
      if (await page.locator('#chat-open').isVisible()) await page.locator('#chat-open').click()
      await find('#prompt','Order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian')
      await page.locator('#chat-log .options').waitFor()
      if (await page.locator('#chat-log .options').getByText(/^Add D/).count()) {
        await page.locator('#chat-form button:enabled').waitFor()
        await find('#prompt','add the cheapest one to my cart')
      }
      await page.locator('#chat-log').getByText('Yes',{exact:true}).waitFor()
      await page.screenshot({path:'test-results/chat-'+width+'.png'})
      await click('Yes')
      await page.locator('#chat-log').getByText(/placed for/i).waitFor()
      await click('Track order')
      await page.locator('#chat-log details').filter({hasText:'track_order'}).waitFor()
      assert.equal(await page.locator('#count').innerText(),'0')
      console.log('PASS', width, 'preferences, cart, preview, checkout, cancellation, history, chat, tracking')
    } catch(err) {
      await page.screenshot({path:'test-results/failure-'+width+'.png'})
      throw err
    } finally { await page.close() }
  }
  assert.deepEqual(problems,[])
} finally { await browser.close() }
