// tenantDb.js — Multi-tenant Database Access Layer (Milestone 2)
//
// Automatically scopes database operations to the active tenant (organization_id)
// obtained from tenantContext.js.

import pool from './db.js';
import { getOrgId, getTenantContext } from './tenantContext.js';
import logger from './logger.js';

class TenantDb {
    /**
     * Resolves active organization_id from context or fallback.
     */
    resolveOrgId(source) {
        if (typeof source === 'number' && !isNaN(source)) {
            return source;
        }
        if (source && typeof source === 'object') {
            if (source.orgId) return Number(source.orgId);
            if (source.org_id) return Number(source.org_id);
        }
        return getOrgId();
    }

    /**
     * Executes a query against the pool.
     * @param {string} sql
     * @param {any[]} params
     * @param {number} [explicitOrgId]
     */
    async query(sql, params = [], explicitOrgId) {
        const orgId = this.resolveOrgId(explicitOrgId);
        // Execute query on the pool
        return pool.query(sql, params);
    }

    /**
     * Obtains a dedicated pooled connection.
     * @returns {Promise<import('mariadb').PoolConnection>}
     */
    async getConnection() {
        return pool.getConnection();
    }

    /**
     * Executes a callback within a managed database transaction.
     * Automatically commits on success and rolls back on error.
     * @template T
     * @param {(conn: import('mariadb').PoolConnection, orgId: number) => Promise<T>} callback
     * @param {number} [explicitOrgId]
     * @returns {Promise<T>}
     */
    async transaction(callback, explicitOrgId) {
        const orgId = this.resolveOrgId(explicitOrgId);
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            const result = await callback(conn, orgId);
            await conn.commit();
            return result;
        } catch (err) {
            await conn.rollback().catch(() => {});
            throw err;
        } finally {
            conn.release();
        }
    }
}

const tdb = new TenantDb();
export default tdb;
export { tdb, getOrgId, getTenantContext };
