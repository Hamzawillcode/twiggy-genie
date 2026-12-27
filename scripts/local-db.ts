import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve, join } from 'node:path'
import pg from 'pg'

const command = process.argv[2]
const port = 55432
const host = '127.0.0.1'
const root = resolve('.local')
const data = join(root, 'pgdata')
const credentials = join(root, 'admin-password')
const envFile = join(root, 'database.env')
const isWin = process.platform === 'win32'
const defaultDir = isWin ? 'C:/Program Files/PostgreSQL' : '/usr/lib/postgresql'
const version = existsSync(defaultDir) && readdirSync(defaultDir)
  .filter(s => /^\d+$/.test(s)).sort((a,b) => Number(b)-Number(a))[0]
const bin = process.env.PG_BIN || (version ? join(defaultDir,version,'bin') : '')
const run = (name: string, args: string[]) =>
  execFileSync(join(bin,name+(isWin ? '.exe' : '')), args, {stdio:'inherit', windowsHide:true})
const ctl = (...args: string[]) => run('pg_ctl', ['-D', data,...args])
const secret = () => randomBytes(32).toString('hex')
const initialized = () => existsSync(join(data,'PG_VERSION'))
function running() {
  if (!initialized()) return false
  try { ctl('status'); return true } catch { return false }
}

if (command === 'status' || command === 'shell') {
  if (!existsSync(envFile)) throw new Error('Run npm run db:setup first.')
  const password = /twiggy:([0-9a-f]{64})@/.exec(readFileSync(envFile,'utf8'))?.[1]
  if (!password) throw new Error('Check the local credentials file.')
  if (command === 'shell') {
    process.env.PGPASSWORD = password
    run('psql',['-h',host,'-p',String(port),'-U','twiggy','-d','twiggy_dev','-X'])
  } else {
    for (const database of ['twiggy_dev','twiggy_test']) {
      const client = new pg.Client({host,port,database,user:'twiggy',password,connectionTimeoutMillis:3000})
      await client.connect()
      try {
        const {rows:[row]} = await client.query(`SELECT current_database() AS database,
          current_user AS role, inet_server_addr() AS host, inet_server_port() AS port,
          (SELECT count(*) FROM restaurants)::int AS restaurants, (SELECT count(*) FROM dishes)::int AS dishes`)
        process.stdout.write(JSON.stringify(row)+'\n')
      } finally { await client.end() }
    }
  }
} else if (command === 'stop') {
  if (running()) ctl('stop','-m','fast','-w')
} else if (command === 'setup' || command === 'start') {
  if (!initialized()) {
    if (command === 'start') throw new Error('Run npm run db:setup first.')
    mkdirSync(root, {recursive:true,mode:0o700})
    if (!existsSync(credentials)) writeFileSync(credentials,secret()+'\n',{flag:'wx',mode:0o600})
    run('initdb',['-D', data,'-U','twiggy_admin','--pwfile='+credentials,
      '--encoding=UTF8','--locale=C','--auth=scram-sha-256'])
  }
  if (!running()) ctl('start','-l',join(root,'postgres.log'),'-o','-h '+host+' -p '+port,'-w')
  if (command === 'setup') {
    const client = new pg.Client({host, port, database:'postgres', user:'twiggy_admin',
      password:readFileSync(credentials,'utf8').trim()})
    await client.connect()
    try {
      if (!existsSync(envFile)) {
        const url = 'postgresql://twiggy:'+secret()+'@'+host+':'+port+'/'
        writeFileSync(envFile,'DATABASE_URL='+url+'twiggy_dev\nTEST_DATABASE_URL='+url+'twiggy_test\n',
          {flag:'wx', mode:0o600})
      }
      process.loadEnvFile(envFile)
      const password = /twiggy:([0-9a-f]{64})@/.exec(readFileSync(envFile,'utf8'))?.[1]
      if (!password) throw new Error('Check the local credentials file.')
      const user = await client.query("SELECT 1 FROM pg_roles WHERE rolname='twiggy'")
      if (!user.rowCount) await client.query("CREATE ROLE twiggy LOGIN PASSWORD '"+password+"'")
      for (const name of ['twiggy_dev','twiggy_test']) {
        if (!(await client.query('SELECT 1 FROM pg_database WHERE datname=$1',[name])).rowCount)
          await client.query('CREATE DATABASE '+name+' OWNER twiggy')
      }
    } finally { await client.end() }
    for (const db of ['twiggy_dev','twiggy_test']) {
      const local = new URL(readFileSync(envFile,'utf8').split('\n')[0].slice('DATABASE_URL='.length))
      if (local.hostname !== host || local.port !== String(port)) throw new Error('Expected a local database')
      local.pathname = '/'+db
      execFileSync(process.execPath, ['scripts/migrate.ts'], {
        stdio:'inherit',windowsHide:true,env:{...process.env, DATABASE_URL:local.href, NODE_ENV:'development'}
      })
    }
  }
} else throw new Error('Expected setup, start, stop, status or shell.')
