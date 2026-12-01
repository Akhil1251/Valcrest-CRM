import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { roundMoney } from '@/lib/invoices'
import { applyInvoicePayment, getAdminSupabase } from '@/lib/invoice-server'
import { verifyRazorpayWebhookSignature } from '@/lib/razorpay'

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text()
    const signature = request.headers.get('x-razorpay-signature') || ''

    if (!process.env.RAZORPAY_WEBHOOK_SECRET) {
      return NextResponse.json({ error: 'Webhook secret not configured.' }, { status: 500 })
    }

    if (!signature || !verifyRazorpayWebhookSignature(rawBody, signature)) {
      return NextResponse.json({ error: 'Invalid webhook signature.' }, { status: 401 })
    }

    const event = JSON.parse(rawBody)
    const eventType = event?.event as string | undefined

    if (eventType !== 'payment.captured' && eventType !== 'order.paid') {
      return NextResponse.json({ received: true, ignored: true })
    }

    const paymentEntity = event?.payload?.payment?.entity
    if (!paymentEntity?.id) {
      return NextResponse.json({ received: true, ignored: true })
    }

    const notes = paymentEntity.notes || event?.payload?.order?.entity?.notes || {}
    const invoiceId = notes.invoice_id as string | undefined
    const shareToken = notes.share_token as string | undefined

    if (!invoiceId && !shareToken) {
      return NextResponse.json({ received: true, ignored: true })
    }

    const supabaseAdmin = getAdminSupabase()
    let query = supabaseAdmin.from('invoices').select('id, share_token')
    if (invoiceId) {
      query = query.eq('id', invoiceId)
    } else if (shareToken) {
      query = query.eq('share_token', shareToken)
    }

    const { data: invoice } = await query.maybeSingle()
    if (!invoice) {
      return NextResponse.json({ received: true, invoiceFound: false })
    }

    const paidRupees = roundMoney((Number(paymentEntity.amount) || 0) / 100)
    if (paidRupees <= 0) {
      return NextResponse.json({ received: true, ignored: true })
    }

    await applyInvoicePayment({
      invoiceId: invoice.id,
      amount: paidRupees,
      paymentMethod: 'razorpay',
      installmentNumber: Number(notes.installment_number || 0) || undefined,
      razorpayOrderId: paymentEntity.order_id || null,
      razorpayPaymentId: paymentEntity.id,
      referenceNumber: paymentEntity.id,
      notes: paymentEntity.method
        ? `Paid via Razorpay Webhook (${paymentEntity.method})`
        : 'Paid via Razorpay Webhook',
    })

    revalidatePath(`/pay/${invoice.share_token}`)
    revalidatePath('/invoices')

    return NextResponse.json({ received: true, recorded: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Webhook processing failed'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
