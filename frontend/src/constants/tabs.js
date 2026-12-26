/**
 * tabs.js — centralised tab label arrays for App.jsx
 * USER_TABS: dealer-facing navigation
 * ADMIN_TABS: admin-facing navigation (unchanged)
 */

export const USER_TABS = [
    'Dashboard',
    'Register Dealer',
    'Create Quotation',
    'My Quotations',
    'Receivables Ageing',
    'Pending Orders',
    'Ageing Stock',
    'Dispatch Status',
]

export const ADMIN_TABS = [
    'Operations',
    'Dead Stock',
    'Analytics',
    'Record Sale',
    'Retailers',
    'Suppliers',
    'Bale Intake',
    'Quotation Requests',
    'Manage Products',
    'AI Agents',
    'Manufacturing',
    'Setup',
]

/** Tabs that disappear when an owner switches the matching module off in Setup. */
export const TAB_MODULE = {
    1: 'insights', 2: 'insights', 3: 'sales', 4: 'sales', 5: 'purchasing', 6: 'purchasing', 7: 'sales', 9: 'ai_agents',
}
