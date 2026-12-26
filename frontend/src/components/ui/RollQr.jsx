import { useEffect, useState } from 'react'

/** A real, scannable QR code for a roll or lot code. */
export default function RollQr({ code, size = 120 }) {
    const [qr, setQr] = useState(null)
    useEffect(() => {
        let live = true
        import('@zxing/library').then(({ QRCodeWriter, BarcodeFormat }) => {
            const m = new QRCodeWriter().encode(String(code), BarcodeFormat.QR_CODE, 0, 0, new Map())
            let path = ''
            for (let y = 0; y < m.getHeight(); y++) for (let x = 0; x < m.getWidth(); x++) if (m.get(x, y)) path += `M${x} ${y}h1v1h-1z`
            if (live) setQr({ path, n: m.getWidth() })
        }).catch(() => {})
        return () => { live = false }
    }, [code])
    return (
        <svg width={size} height={size} viewBox={`0 0 ${qr?.n || 29} ${qr?.n || 29}`} role="img" aria-label={`QR code ${code}`} shapeRendering="crispEdges">
            <rect width="100%" height="100%" fill="#fff" />
            {qr && <path d={qr.path} fill="#000" />}
        </svg>
    )
}
