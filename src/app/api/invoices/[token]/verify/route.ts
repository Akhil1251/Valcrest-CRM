import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { roundMoney } from '@/lib/invoices'
import { applyInvoicePayment, getAdminSupabase } from '@/lib/invoice-server'
import { fetchRazorpayPayment, verifyRazorpayCheckoutSignature } from '@/lib/razorpay'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params
    const body = await request.json()

    const razorpayOrderId = String(body?.razorpay_order_id || '')
    const razorpayPaymentId = String(body?.razorpay_payment_id || '')
    const razorpaySignature = String(body?.razorpay_signature || '')

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return NextResponse.json(
        { error: 'Missing Razorpay payment verification parameters.' },
        { status: 400 }
      )
    }

    // 1. Verify HMAC signature from Razorpay Checkout
    const isValidSignature = verifyRazorpayCheckoutSignature({
      orderId: razorpayOrderId,
      paymentId: razorpayPaymentId,
      signature: razorpaySignature,
    })

    if (!isValidSignature) {
      return NextResponse.json(
        { error: 'Invalid payment signature. Verification failed.' },
        { status: 400 }
      )
    }

    // 2. Load invoice by share_token
    const supabaseAdmin = getAdminSupabase()
    const { data: invoice, error: invError } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('share_token', token)
      .single()

    if (invError || !invoice) {
      return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 })
    }

    // 3. Fetch authoritative payment record from Razorpay REST API
    const rzpPayment = await fetchRazorpayPayment(razorpayPaymentId)
    if (rzpPayment.order_id && rzpPayment.order_id !== razorpayOrderId) {
      return NextResponse.json(
        { error: 'Payment does not match the created Razorpay order.' },
        { status: 400 }
      )
    }

    if (rzpPayment.status !== 'captured' && rzpPayment.status !== 'authorized') {
      return NextResponse.json(
        { error: `Payment status is '${rzpPayment.status}', expected captured/authorized.` },
        { status: 400 }
      )
    }

    const paidRupees = roundMoney(rzpPayment.amount / 100)
    const installmentFromNotes = Number(rzpPayment.notes?.installment_number || 0) || undefined

    // 4. Record payment idempotently and update invoice totals
    const result = await applyInvoicePayment({
      invoiceId: invoice.id,
      amount: paidRupees,
      paymentMethod: 'razorpay',
      installmentNumber: installmentFromNotes,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      referenceNumber: razorpayPaymentId,
      notes: rzpPayment.method ? `Paid via Razorpay (${rzpPayment.method})` : 'Paid via Razorpay',
    })

    revalidatePath(`/pay/${token}`)
    revalidatePath('/invoices')

    return NextResponse.json({
      success: true,
      alreadyRecorded: result.alreadyRecorded,
      payment: result.payment,
      invoice: result.invoice,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Payment verification failed.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
