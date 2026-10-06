// tenantContext.js — Asynchronous Tenant Context (Milestone 2)
//
// Uses Node's AsyncLocalStorage to track the active organization_id
// throughout asynchronous execution chains (Express routes, database helpers,
// and AI agent tool invocations) without polluting every function signature.

import { AsyncLocalStorage } from 'async_hooks';

const storage = new AsyncLocalStorage();

/**
 * runWithTenant(context, callback)
 * Runs callback within the tenant context.
 * @param {{ orgId: number, userId?: number, role?: string, slug?: string }} context
 * @param {() => any} callback
 */
export function runWithTenant(context, callback) {
    if (!context || !context.orgId) {
        throw new Error('runWithTenant: context must include a valid orgId');
    }
    const safeContext = Object.freeze({
        orgId:  Number(context.orgId),
        userId: context.userId ? Number(context.userId) : null,
        role:   context.role || 'user',
        slug:   context.slug || null,
    });
    return storage.run(safeContext, callback);
}

/**
 * getTenantContext() — returns the active context or null if outside a tenant scope.
 * @returns {{ orgId: number, userId?: number, role?: string, slug?: string } | null}
 */
export function getTenantContext() {
    return storage.getStore() || null;
}

/**
 * getOrgId(fallback?) — returns the active organization_id.
 * If outside tenant context and no fallback is given, throws an error to prevent
 * accidental unscoped queries.
 * @param {number} [fallback]
 * @returns {number}
 */
export function getOrgId(fallback) {
    const store = storage.getStore();
    if (store && store.orgId) {
        return store.orgId;
    }
    if (fallback !== undefined && fallback !== null) {
        return Number(fallback);
    }
    throw new Error('Tenant context missing: no active organization_id in current context');
}
