import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'

test('Render login rate limit uses the nearest forwarded address only', async () => {
  process.env.NODE_ENV='test'
  process.env.RENDER='true'
  process.env.RENDER_EXTERNAL_URL='https://twiggy.example'
  const { app } = await import('../src/app.ts')
  const server = app.listen(0,'127.0.0.1')
  try {
    await once(server,'listening')
    const addr=server.address()
    assert(addr && typeof addr!=='string')
    async function remaining(chain:string) {
      const response=await fetch('http://127.0.0.1:'+port+'/api/auth/login',{
        method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':chain},body:'{}'
      })
      await response.text()
      assert.equal(response.status,400)
      return Number(response.headers.get('ratelimit')?.match(/remaining=(\d+)/)?.[1])
    }
    const port=addr.port
    const first=await remaining('192.0.2.1, 198.51.100.1')
    assert.equal(await remaining('192.0.2.2, 198.51.100.1'),first-1)
    assert.equal(await remaining('192.0.2.2, 198.51.100.2'),first)
  } finally { server.close() }
})
