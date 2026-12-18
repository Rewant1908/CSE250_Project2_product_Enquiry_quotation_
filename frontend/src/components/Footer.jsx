/**
 * Footer.jsx — Shared dealer footer
 */
export default function Footer({ brandName = 'KT Impex' }) {
    return (
        <footer className="kt-footer">
            <div className="kt-footer-inner">
                <p className="kt-footer-text">
                    {brandName} &nbsp;|&nbsp; Textile ERP Wholesale &amp; Factory Sourcing Portal
                </p>
            </div>
        </footer>
    )
}
