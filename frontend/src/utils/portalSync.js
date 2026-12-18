import { useEffect, useRef } from 'react'

const CHANNEL_NAME = 'kt_impex_erp_sync'
const EVENT_NAME = 'kt:erp-sync'

let channel = null
function getChannel() {
    if (channel) return channel
    if (typeof BroadcastChannel !== 'undefined') {
        try {
            channel = new BroadcastChannel(CHANNEL_NAME)
        } catch {
            channel = null
        }
    }
    return channel
}

export function broadcastErpSync(reason = 'mutation') {
    const payload = { reason, ts: Date.now() }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: payload }))
    }
    const ch = getChannel()
    if (ch) {
        try {
            ch.postMessage(payload)
        } catch {
            // ignore closed channel
        }
    }
}

/**
 * Revalidates live server data whenever another tab (e.g. Admin <-> Dealer) or
 * an in-app mutation updates shared inventory, quotations, orders, or invoices,
 * or when the browser tab regains focus.
 */
export function useLiveSync(refreshFn, enabled = true) {
    const fnRef = useRef(refreshFn)
    useEffect(() => {
        fnRef.current = refreshFn
    }, [refreshFn])

    useEffect(() => {
        if (!enabled || typeof window === 'undefined') return undefined

        let timer = null
        const schedule = () => {
            if (timer) clearTimeout(timer)
            timer = setTimeout(() => {
                timer = null
                if (typeof fnRef.current === 'function') {
                    fnRef.current()
                }
            }, 250)
        }

        const onWindowEvent = () => schedule()
        const onVisibility = () => {
            if (document.visibilityState === 'visible') schedule()
        }

        window.addEventListener(EVENT_NAME, onWindowEvent)
        window.addEventListener('focus', onWindowEvent)
        document.addEventListener('visibilitychange', onVisibility)

        const ch = getChannel()
        const onChannelMsg = () => schedule()
        if (ch) ch.addEventListener('message', onChannelMsg)

        return () => {
            if (timer) clearTimeout(timer)
            window.removeEventListener(EVENT_NAME, onWindowEvent)
            window.removeEventListener('focus', onWindowEvent)
            document.removeEventListener('visibilitychange', onVisibility)
            if (ch) ch.removeEventListener('message', onChannelMsg)
        }
    }, [enabled])
}
