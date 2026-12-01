'use client'

import { useState, useMemo } from 'react'
import Script from 'next/script'
import { useRouter } from 'next/navigation'
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  XCircle,
  ShieldCheck,
  Printer,
  CreditCard,
  Loader2,
  Receipt,
  Calendar,
  User,
  Phone,
  Mail,
  Split,
  FileText,
  Building2,
  MapPin,
} from 'lucide-react'
import {
  COMPANY_CONTACT_INFO,
  computeInvoiceSummary,
  formatCurrency,
  formatDateShort,
  formatDateTimeIST,
  PAYMENT_METHOD_LABELS,
  type InvoiceRecord,
} from '@/lib/invoices'

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void
      on: (event: string, cb: (resp: unknown) => void) => void
    }
  }
}

export default function PayInvoiceClient({
  initialInvoice,
  ownerDisplayName,
  razorpayConfigured,
  todayDateStr,
}: {
  initialInvoice: InvoiceRecord
  ownerDisplayName: string
  razorpayConfigured: boolean
  todayDateStr: string
}) {
  const router = useRouter()
  const [invoice, setInvoice] = useState<InvoiceRecord>(initialInvoice)
  const [scriptLoaded, setScriptLoaded] = useState(false)
  const [isProcessing, setIsProcessing] = useState(false)
  const [paymentChoiceLoading, setPaymentChoiceLoading] = useState<
    'next_installment' | 'full_balance' | null
  >(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  const summary = useMemo(
    () => computeInvoiceSummary(invoice, todayDateStr),
    [invoice, todayDateStr]
  )

  const sortedPayments = useMemo(
    () =>
      [...(invoice.invoice_payments || [])].sort(
        (a, b) => new Date(a.paid_at).getTime() - new Date(b.paid_at).getTime()
      ),
    [invoice.invoice_payments]
  )

  const ensureRazorpayScript = async (): Promise<boolean> => {
    if (typeof window === 'undefined') return false
    if (window.Razorpay) return true

    return await new Promise<boolean>((resolve) => {
      const existing = document.querySelector<HTMLScriptElement>(
        'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
      )
      if (existing) {
        existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)))
        existing.addEventListener('error', () => resolve(false))
        setTimeout(() => resolve(Boolean(window.Razorpay)), 2500)
        return
      }
      const script = document.createElement('script')
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.async = true
      script.onload = () => resolve(Boolean(window.Razorpay))
      script.onerror = () => resolve(false)
      document.body.appendChild(script)
    })
  }

  const handlePayNow = async (choice: 'next_installment' | 'full_balance') => {
    setErrorMsg(null)
    setSuccessMsg(null)
    setIsProcessing(true)
    setPaymentChoiceLoading(choice)

    try {
      const ready = scriptLoaded && window.Razorpay ? true : await ensureRazorpayScript()
      if (!ready || !window.Razorpay) {
        throw new Error('Could not load Razorpay Checkout. Please check your internet connection.')
      }

      const orderRes = await fetch(`/api/invoices/${invoice.share_token}/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentChoice: choice }),
      })

      const orderData = await orderRes.json()
      if (!orderRes.ok) {
        throw new Error(orderData.error || 'Failed to initiate payment order.')
      }

      const options: Record<string, unknown> = {
        key: orderData.keyId,
        amount: orderData.amount,
        currency: orderData.currency || 'INR',
        name: 'Valcrest Solutions',
        description: `${invoice.title} (${invoice.invoice_number})`,
        order_id: orderData.orderId,
        prefill: {
          name: invoice.client_name,
          email: invoice.client_email || undefined,
          contact: invoice.client_phone,
        },
        notes: {
          invoice_number: invoice.invoice_number,
          share_token: invoice.share_token,
        },
        theme: {
          color: '#4f46e5',
        },
        handler: async (response: {
          razorpay_order_id: string
          razorpay_payment_id: string
          razorpay_signature: string
        }) => {
          try {
            const verifyRes = await fetch(`/api/invoices/${invoice.share_token}/verify`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(response),
            })

            const verifyData = await verifyRes.json()
            if (!verifyRes.ok) {
              setErrorMsg(verifyData.error || 'Payment verification failed.')
              return
            }

            if (verifyData.invoice) {
              setInvoice(verifyData.invoice)
            }
            setSuccessMsg(
              `Payment successful! Receipt ${verifyData.payment?.receipt_number || ''} has been generated below.`
            )
            router.refresh()
          } catch (err: unknown) {
            setErrorMsg(
              err instanceof Error ? err.message : 'Error verifying payment. Contact support.'
            )
          } finally {
            setIsProcessing(false)
            setPaymentChoiceLoading(null)
          }
        },
        modal: {
          ondismiss: () => {
            setIsProcessing(false)
            setPaymentChoiceLoading(null)
          },
        },
      }

      const rzp = new window.Razorpay(options)
      rzp.on('payment.failed', (resp: unknown) => {
        const failedResp = resp as { error?: { description?: string } }
        setErrorMsg(failedResp?.error?.description || 'Payment failed or was declined.')
        setIsProcessing(false)
        setPaymentChoiceLoading(null)
      })
      rzp.open()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start Razorpay checkout.')
      setIsProcessing(false)
      setPaymentChoiceLoading(null)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100 py-6 px-3 sm:px-6 print:bg-white print:p-0">
      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onLoad={() => setScriptLoaded(true)}
      />

      <div className="max-w-3xl mx-auto space-y-5">
        {/* Top Action Bar */}
        <div className="flex items-center justify-between gap-3 print:hidden">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Live Verified Invoice &amp; Payment Portal</span>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold shadow-sm cursor-pointer"
          >
            <Printer className="w-4 h-4" /> Print / Download PDF
          </button>
        </div>

        {/* Success / Error Toast Banners */}
        {successMsg && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-start gap-3 text-sm text-emerald-800 print:hidden">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">Payment Received &amp; Receipt Generated</div>
              <div className="text-xs mt-0.5">{successMsg}</div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-start gap-3 text-sm text-red-700 print:hidden">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>{errorMsg}</div>
          </div>
        )}

        {/* Main Invoice Sheet */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden print:border-none print:shadow-none">
          {/* Status Header Strip */}
          {summary.effectiveStatus === 'paid' && (
            <div className="bg-emerald-600 text-white px-5 py-3 flex items-center justify-between text-xs sm:text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" /> PAID IN FULL — OFFICIAL RECEIPT
              </span>
              <span>{formatCurrency(summary.amountPaid)} Received</span>
            </div>
          )}

          {summary.effectiveStatus === 'partially_paid' && (
            <div className="bg-amber-500 text-white px-5 py-3 flex items-center justify-between text-xs sm:text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <Clock className="w-4 h-4" /> PARTIALLY PAID — BALANCE DUE
              </span>
              <span>Remaining: {formatCurrency(summary.remainingAmount)}</span>
            </div>
          )}

          {summary.effectiveStatus === 'overdue' && (
            <div className="bg-orange-600 text-white px-5 py-3 flex items-center justify-between text-xs sm:text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" /> OVERDUE — DUE DATE PASSED ({formatDateShort(invoice.due_date)})
              </span>
              <span>Balance: {formatCurrency(summary.remainingAmount)}</span>
            </div>
          )}

          {summary.effectiveStatus === 'expired' && (
            <div className="bg-red-600 text-white px-5 py-3 flex items-center justify-between text-xs sm:text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <XCircle className="w-4 h-4" /> INVOICE EXPIRED ON {formatDateShort(invoice.due_date)}
              </span>
              <span>Online Payments Closed</span>
            </div>
          )}

          {summary.effectiveStatus === 'cancelled' && (
            <div className="bg-slate-600 text-white px-5 py-3 flex items-center justify-between text-xs sm:text-sm font-semibold">
              <span className="inline-flex items-center gap-2">
                <XCircle className="w-4 h-4" /> INVOICE CANCELLED
              </span>
            </div>
          )}

          <div className="p-5 sm:p-8 space-y-6">
            {/* Brand & Invoice Metadata */}
            <div className="flex flex-col sm:flex-row justify-between items-start gap-4 pb-6 border-b border-slate-200">
              <div className="space-y-2.5 max-w-md">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/logo.png"
                  alt="Valcrest Solutions"
                  className="h-12 w-auto object-contain"
                />
                <div className="text-xs text-slate-600 space-y-1.5 pt-1">
                  <div className="font-bold text-slate-800">{COMPANY_CONTACT_INFO.companyName}</div>
                  <div className="flex items-start gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                    <span>
                      <strong className="text-slate-700">Registered Address:</strong>{' '}
                      {COMPANY_CONTACT_INFO.registeredAddress}
                    </span>
                  </div>
                  <div className="flex items-start gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                    <span>
                      <strong className="text-slate-700">Corporate Address:</strong>{' '}
                      {COMPANY_CONTACT_INFO.corporateAddress}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
                    <a
                      href={`tel:${COMPANY_CONTACT_INFO.phone.replace(/\s+/g, '')}`}
                      className="inline-flex items-center gap-1.5 text-slate-700 hover:text-indigo-600 font-medium"
                    >
                      <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      {COMPANY_CONTACT_INFO.phone}
                    </a>
                    <a
                      href={`mailto:${COMPANY_CONTACT_INFO.email}`}
                      className="inline-flex items-center gap-1.5 text-slate-700 hover:text-indigo-600 font-medium"
                    >
                      <Mail className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      {COMPANY_CONTACT_INFO.email}
                    </a>
                  </div>
                </div>
              </div>

              <div className="sm:text-right">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Invoice
                </div>
                <div className="text-xl font-bold font-mono text-slate-900">
                  {invoice.invoice_number}
                </div>
                <div className="text-xs text-slate-500 mt-1 space-y-0.5">
                  <div>
                    Invoice Date: <strong className="text-slate-800">{formatDateShort(invoice.invoice_date)}</strong>
                  </div>
                  <div>
                    Final Due Date: <strong className="text-slate-800">{formatDateShort(invoice.due_date)}</strong>
                  </div>
                </div>
              </div>
            </div>

            {/* Client & Owner Info */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 rounded-xl p-4 border border-slate-200/80">
              <div className="space-y-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Billed To
                </div>
                <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-indigo-600" />
                  {invoice.client_name}
                </div>
                <div className="text-xs text-slate-600 flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-emerald-600" />
                  {invoice.client_phone}
                </div>
                {invoice.client_email && (
                  <div className="text-xs text-slate-600 flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    {invoice.client_email}
                  </div>
                )}
              </div>

              <div className="space-y-1 sm:text-right">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Invoice For / Payment Owner
                </div>
                <div className="text-sm font-bold text-slate-900">{invoice.title}</div>
                {invoice.description && (
                  <div className="text-xs text-slate-600">{invoice.description}</div>
                )}
                <div className="text-xs text-slate-500">
                  Account Manager: <strong className="text-slate-700">{ownerDisplayName}</strong>
                </div>
              </div>
            </div>

            {/* Amount Totals */}
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 flex justify-between">
                <span>Description</span>
                <span>Amount</span>
              </div>
              <div className="p-4 flex items-start justify-between gap-4">
                <div>
                  <div className="font-semibold text-slate-900 text-sm">{invoice.title}</div>
                  {invoice.description && (
                    <div className="text-xs text-slate-500 mt-0.5">{invoice.description}</div>
                  )}
                </div>
                <div className="font-bold text-slate-900 text-base shrink-0">
                  {formatCurrency(summary.totalAmount)}
                </div>
              </div>
              <div className="bg-slate-50/80 px-4 py-3 border-t border-slate-200 grid grid-cols-3 gap-2 text-xs sm:text-sm">
                <div>
                  <span className="text-slate-500 block text-[11px]">Total Invoice</span>
                  <span className="font-bold text-slate-900">
                    {formatCurrency(summary.totalAmount)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">Paid So Far</span>
                  <span className="font-bold text-emerald-600">
                    {formatCurrency(summary.amountPaid)}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-slate-500 block text-[11px]">Remaining Due</span>
                  <span className="font-bold text-indigo-700">
                    {formatCurrency(summary.remainingAmount)}
                  </span>
                </div>
              </div>
            </div>

            {/* Split Payment Schedule (if enabled) */}
            {invoice.is_split_payment && summary.splits.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Split className="w-3.5 h-3.5 text-indigo-600" /> Split Payment Schedule (
                  {summary.splits.length} Parts)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {summary.splits.map((sp) => {
                    const isNextUp =
                      !sp.isPaid && sp.installment_number === summary.nextInstallmentNumber
                    return (
                      <div
                        key={sp.installment_number}
                        className={`p-3.5 rounded-xl border ${
                          sp.isPaid
                            ? 'bg-emerald-50 border-emerald-200'
                            : isNextUp
                              ? 'bg-indigo-50/60 border-indigo-200'
                              : sp.isPastDue
                                ? 'bg-orange-50 border-orange-200'
                                : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-bold">
                          <span className="text-slate-800">
                            {sp.label || `Part ${sp.installment_number}`}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] ${
                              sp.isPaid
                                ? 'bg-emerald-600 text-white'
                                : sp.isPastDue
                                  ? 'bg-orange-600 text-white'
                                  : isNextUp
                                    ? 'bg-indigo-600 text-white'
                                    : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {sp.isPaid
                              ? 'PAID'
                              : sp.isPartiallyPaid
                                ? 'PARTIAL'
                                : sp.isPastDue
                                  ? 'OVERDUE'
                                  : isNextUp
                                    ? 'DUE NOW'
                                    : 'UPCOMING'}
                          </span>
                        </div>
                        <div className="text-lg font-bold text-slate-900 mt-1">
                          {formatCurrency(sp.amount)}
                        </div>
                        <div className="text-xs text-slate-600 flex items-center justify-between gap-2 mt-1">
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5" /> Due:{' '}
                            <strong>{formatDateShort(sp.due_date)}</strong>
                          </span>
                          {!sp.isPaid && sp.isPartiallyPaid && (
                            <span className="text-[11px] font-semibold text-amber-700">
                              Left: {formatCurrency(sp.remainingAmount)}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Online Razorpay Payment Buttons */}
            {summary.canPayOnline && (
              <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-4 sm:p-5 space-y-3 print:hidden">
                {!razorpayConfigured ? (
                  <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                    Online payment gateway is being configured. Please contact {ownerDisplayName} to complete payment.
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-slate-900">
                        {invoice.is_split_payment
                          ? `Pay Split Part ${summary.nextInstallmentNumber} Now`
                          : `Complete Payment Online`}
                      </div>
                      <div className="text-xs text-slate-600">
                        Instant UPI, Cards, NetBanking &amp; Wallets via Razorpay. Receipt updates live on this link.
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={() => handlePayNow('next_installment')}
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-sm disabled:opacity-50 cursor-pointer"
                      >
                        {paymentChoiceLoading === 'next_installment' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <CreditCard className="w-4 h-4" />
                        )}
                        Pay {formatCurrency(summary.nextInstallmentAmount)}
                      </button>

                      {invoice.is_split_payment &&
                        summary.remainingAmount > summary.nextInstallmentAmount + 0.01 && (
                          <button
                            type="button"
                            disabled={isProcessing}
                            onClick={() => handlePayNow('full_balance')}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-indigo-300 text-indigo-700 hover:bg-indigo-50 text-xs font-bold disabled:opacity-50 cursor-pointer"
                          >
                            {paymentChoiceLoading === 'full_balance' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : null}
                            Pay Full {formatCurrency(summary.remainingAmount)}
                          </button>
                        )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Expired Notice */}
            {summary.effectiveStatus === 'expired' && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-xs sm:text-sm text-red-700 flex items-start gap-2.5">
                <XCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <strong>This invoice expired on {formatDateShort(invoice.due_date)}.</strong>{' '}
                  Online payments are closed. Please reach out to {ownerDisplayName} if you need a new invoice link.
                </div>
              </div>
            )}

            {/* Live Payment Receipts Section */}
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Receipt className="w-4 h-4 text-emerald-600" />
                  Live Payment Receipts ({sortedPayments.length})
                </h2>
              </div>

              {sortedPayments.length === 0 ? (
                <div className="text-xs text-slate-500 bg-slate-50 rounded-xl p-4 text-center border border-dashed border-slate-200">
                  No payments recorded yet. Your official receipt will appear here automatically as soon as you pay.
                </div>
              ) : (
                <div className="space-y-3">
                  {sortedPayments.map((p) => (
                    <div
                      key={p.id}
                      id={`receipt-${p.receipt_number}`}
                      className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold font-mono text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded">
                              {p.receipt_number}
                            </span>
                            <span className="text-xs font-semibold text-slate-700">
                              {invoice.is_split_payment ? `Installment #${p.installment_number}` : 'Payment Receipt'}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Verified
                            </span>
                          </div>
                          <div className="text-xs text-slate-600">
                            Paid on <strong>{formatDateTimeIST(p.paid_at)}</strong> via{' '}
                            <strong>{PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}</strong>
                          </div>
                          {(p.razorpay_payment_id || p.reference_number) && (
                            <div className="text-[11px] text-slate-500 font-mono">
                              Transaction ID: {p.razorpay_payment_id || p.reference_number}
                            </div>
                          )}
                        </div>

                        <div className="sm:text-right flex sm:flex-col items-center sm:items-end justify-between gap-2">
                          <div className="text-lg font-bold text-emerald-700">
                            {formatCurrency(p.amount)}
                          </div>
                          <button
                            type="button"
                            onClick={() => window.print()}
                            className="print:hidden inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" /> Print Receipt
                          </button>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-emerald-200/70 text-[11px] text-slate-600 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        <div>
                          <strong className="text-slate-700">Registered Address:</strong>{' '}
                          {COMPANY_CONTACT_INFO.registeredAddress}
                        </div>
                        <div>
                          <strong className="text-slate-700">Corporate Address:</strong>{' '}
                          {COMPANY_CONTACT_INFO.corporateAddress}
                        </div>
                        <div>
                          <strong className="text-slate-700">Phone:</strong>{' '}
                          {COMPANY_CONTACT_INFO.phone}
                        </div>
                        <div>
                          <strong className="text-slate-700">Support Email:</strong>{' '}
                          {COMPANY_CONTACT_INFO.email}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Terms & Conditions */}
            {invoice.terms_and_conditions && (
              <div className="pt-4 border-t border-slate-200">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mb-1.5">
                  <FileText className="w-3.5 h-3.5" /> Terms &amp; Conditions
                </div>
                <p className="text-xs text-slate-600 whitespace-pre-line leading-relaxed">
                  {invoice.terms_and_conditions}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
