import { NextRequest, NextResponse } from 'next/server'
import { computeInvoiceSummary, roundMoney, type InvoiceRecord } from '@/lib/invoices'
import { getAdminSupabase } from '@/lib/invoice-server'
import { createRazorpayOrder, getRazorpayCredentials, isRazorpayConfigured } from '@/lib/razorpay'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params

    if (!isRazorpayConfigured()) {
      return NextResponse.json(
        {
          error:
            'Razorpay API credentials (RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET) are not configured on the server.',
        },
        { status: 503 }
      )
    }

    const body = await request.json().catch(() => ({}))
    const paymentChoice: 'next_installment' | 'full_balance' =
      body?.paymentChoice === 'full_balance' ? 'full_balance' : 'next_installment'

    const supabaseAdmin = getAdminSupabase()
    const { data: invoice, error } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('share_token', token)
      .single()

    if (error || !invoice) {
      return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 })
    }

    const summary = computeInvoiceSummary(invoice as InvoiceRecord)

    if (summary.effectiveStatus === 'paid') {
      return NextResponse.json({ error: 'This invoice is already fully paid.' }, { status: 400 })
    }

    if (summary.effectiveStatus === 'expired') {
      return NextResponse.json(
        { error: 'This invoice has expired after its due date and no longer accepts payments.' },
        { status: 400 }
      )
    }

    if (summary.effectiveStatus === 'cancelled') {
      return NextResponse.json({ error: 'This invoice has been cancelled.' }, { status: 400 })
    }

    const amountInRupees = roundMoney(
      paymentChoice === 'full_balance'
        ? summary.remainingAmount
        : summary.nextInstallmentAmount
    )

    if (amountInRupees <= 0) {
      return NextResponse.json({ error: 'No payable balance remaining.' }, { status: 400 })
    }

    const installmentNumber =
      paymentChoice === 'full_balance' ? summary.nextInstallmentNumber : summary.nextInstallmentNumber

    const order = await createRazorpayOrder({
      amountInRupees,
      currency: invoice.currency || 'INR',
      receipt: `${invoice.invoice_number}-P${installmentNumber}`,
      notes: {
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        share_token: invoice.share_token,
        installment_number: String(installmentNumber),
        payment_choice: paymentChoice,
      },
    })

    const { keyId } = getRazorpayCredentials()

    return NextResponse.json({
      keyId,
      orderId: order.id,
      amount: order.amount,
      amountInRupees,
      currency: order.currency,
      installmentNumber,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to initiate Razorpay payment.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
