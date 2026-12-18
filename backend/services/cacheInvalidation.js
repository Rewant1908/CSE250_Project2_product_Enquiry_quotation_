// backend/services/cacheInvalidation.js
// Centralized post-commit Redis cache invalidation across Admin and Dealer portals.
// Always invoke AFTER conn.commit() so rolled-back transactions never poison or evict cache mid-flight.

import { del, flush } from '../cache.js';

export function invalidatePortalCaches(orgId) {
    const scope = orgId || 1;
    Promise.allSettled([
        flush(`t:${scope}:thans:*`),
        flush('thans:*'),
        del(`t:${scope}:dashboard`, 'dashboard'),
        flush(`t:${scope}:analytics:*`),
        flush('analytics:*'),
    ]).catch(() => {});
}
