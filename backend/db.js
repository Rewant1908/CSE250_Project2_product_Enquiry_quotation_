import { createPool } from 'mariadb';
import config from './config.js';

// dotenv is loaded once in server.js before any imports.
// Do NOT call config() here — it causes a duplicate dotenv load
// and makes dotenv@17 report "injecting env (0)" twice on startup.
//
// Milestone 1: pool size / port come from validated config (DB_POOL_SIZE,
// DB_PORT). Size the pool so that  replicas × DB_POOL_SIZE  stays below the
// MariaDB max_connections limit of your Railway plan.

const pool = createPool({
    host:            config.db.host,
    port:            config.db.port,
    user:            config.db.user,
    password:        config.db.password,
    database:        config.db.database,
    connectionLimit: config.db.poolSize,
    acquireTimeout:  10000,
    bigIntAsNumber:  true
});

export default pool;
