import { getAdminSupabase } from '@/lib/invoice-server'
import { getTodayISTDateString, type InvoiceRecord } from '@/lib/invoices'
import { isRazorpayConfigured } from '@/lib/razorpay'
import PayInvoiceClient from './PayInvoiceClient'
import { AlertCircle } from 'lucide-react'
import Link from 'next/link'

export const dynamic = 'force-dynamic'

export default async function PublicPayInvoicePage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params

  const supabaseAdmin = getAdminSupabase()
  const { data: invoice, error } = await supabaseAdmin
    .from('invoices')
    .select('*, invoice_payments(*)')
    .eq('share_token', token)
    .single()

  if (error || !invoice) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 shadow-sm p-8 text-center">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-4">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Invoice Link Not Found</h1>
          <p className="text-sm text-slate-500 mt-2">
            This payment link is invalid or the invoice may have been removed. Please contact our team for an updated link.
          </p>
          <Link
            href="/"
            className="inline-block mt-6 px-5 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800"
          >
            Go Home
          </Link>
        </div>
      </div>
    )
  }

  let ownerDisplayName = 'Valcrest Team'
  if (invoice.assigned_to) {
    const { data: owner } = await supabaseAdmin
      .from('profiles')
      .select('full_name, email')
      .eq('id', invoice.assigned_to)
      .single()

    if (owner) {
      ownerDisplayName = owner.full_name || owner.email?.split('@')[0] || 'Valcrest Team'
    }
  }

  const normalizedInvoice: InvoiceRecord = {
    ...(invoice as InvoiceRecord),
    invoice_payments: [...(invoice.invoice_payments || [])].sort(
      (a, b) => new Date(a.paid_at).getTime() - new Date(b.paid_at).getTime()
    ),
  }

  return (
    <PayInvoiceClient
      initialInvoice={normalizedInvoice}
      ownerDisplayName={ownerDisplayName}
      razorpayConfigured={isRazorpayConfigured()}
      todayDateStr={getTodayISTDateString()}
    />
  )
}
