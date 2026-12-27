import { app, origin } from './app.ts'
import { pool } from './db.ts'
import { startRetrieval, stopRetrieval } from './retrieval.ts'

const port = Number(process.env.PORT || 3030)
const host = process.env.HOST || '127.0.0.1'
if (process.env.NODE_ENV === 'production' && origin?.protocol!=='https:')
  throw new Error('Set PUBLIC_ORIGIN to the HTTPS deployment URL.')
const ready = await pool.query("SELECT 1 FROM migrations WHERE name='catalog-v1'")
if (!ready.rowCount) throw new Error('Run npm run db:migrate first.')
const server = app.listen(port,host,()=>{
  startRetrieval()
  process.stdout.write('Twiggy Genie listening on '+host+':'+port+'\n')
})
for (const signal of ['SIGINT','SIGTERM']) {
  process.once(signal,()=>{
    stopRetrieval()
    server.close(()=>{void pool.end()})
  })
}
