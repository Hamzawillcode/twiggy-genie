import pg from 'pg'
import { existsSync } from 'node:fs'

if (existsSync('.env')) process.loadEnvFile('.env')
if (process.env.NODE_ENV !== 'production' && existsSync('.local/database.env'))
  process.loadEnvFile('.local/database.env')
const url = process.env.NODE_ENV === 'test' ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL
if (!url) throw new Error('Configure DATABASE_URL or run npm run db:setup first.')
if (process.env.NODE_ENV === 'test' && !new URL(url).pathname.endsWith('_test'))
  throw new Error('Use a dedicated test database with an _test suffix.')
export const pool = new pg.Pool({
  connectionString: url, max: 12, idleTimeoutMillis: 10000, connectionTimeoutMillis: 5000,
  statement_timeout: 12000, application_name: 'twiggy-genie'
})
pool.on('error', () => console.error('Database connection closed unexpectedly.'))

export async function transaction<T>(fn:(db:pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await fn(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {})
    throw error
  } finally { db.release() }
}
