import { useEffect, useRef, useState } from 'react'

/** Camera scan, typed code, or a handheld scanner (which types the code and presses Enter). */
export default function ScanBox({ t, busy, onCode }) {
    const [camera, setCamera] = useState(false)
    const [failed, setFailed] = useState(false)
    const [code, setCode] = useState('')
    const video = useRef(null)
    const found = useRef(onCode)
    useEffect(() => { found.current = onCode })

    useEffect(() => {
        if (!camera) return
        let controls = null
        let live = true
        const start = async () => {
            const { BrowserMultiFormatReader } = await import('@zxing/browser')
            if (!live) return
            controls = await new BrowserMultiFormatReader().decodeFromConstraints(
                { video: { facingMode: 'environment' } }, video.current,
                (result) => {
                    if (!result || !live) return
                    live = false
                    setCamera(false)
                    found.current(result.getText())
                }
            )
            if (!live) controls.stop()
        }
        start().catch(() => { if (live) { setFailed(true); setCamera(false) } })
        return () => { live = false; controls?.stop() }
    }, [camera])

    return (
        <div className="floor-scan">
            {camera && <video ref={video} muted playsInline />}
            <button type="button" className="floor-big" disabled={busy} onClick={() => { setFailed(false); setCamera(!camera) }}>
                {camera ? t.stop : t.scan}
            </button>
            {failed && <p className="floor-error" role="alert">{t.camera_fail}</p>}
            <form className="floor-type" onSubmit={(e) => { e.preventDefault(); onCode(code); setCode('') }}>
                <label><span>{t.type_code}</span>
                    <input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoComplete="off" required maxLength={60} />
                </label>
                <button type="submit" disabled={busy}>{t.find}</button>
            </form>
        </div>
    )
}
