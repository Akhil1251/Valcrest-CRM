import crypto from 'crypto'

export function isRazorpayConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
}

export function getRazorpayCredentials() {
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || ''
  const keySecret = process.env.RAZORPAY_KEY_SECRET || ''

  if (!keyId || !keySecret) {
    throw new Error(
      'Razorpay API credentials are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in your environment.'
    )
  }

  return { keyId, keySecret }
}

export type RazorpayOrderResponse = {
  id: string
  entity: 'order'
  amount: number
  amount_paid: number
  amount_due: number
  currency: string
  receipt: string
  status: string
  attempts: number
  notes: Record<string, string>
  created_at: number
}

export type RazorpayPaymentResponse = {
  id: string
  entity: 'payment'
  amount: number
  currency: string
  status: string
  order_id: string
  method: string
  captured: boolean
  email?: string
  contact?: string
  notes?: Record<string, string>
  created_at: number
}

export async function createRazorpayOrder(params: {
  amountInRupees: number
  currency?: string
  receipt: string
  notes?: Record<string, string>
}): Promise<RazorpayOrderResponse> {
  const { keyId, keySecret } = getRazorpayCredentials()
  const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  const amountInPaise = Math.round(params.amountInRupees * 100)

  if (amountInPaise < 100) {
    throw new Error('Minimum Razorpay payment amount is ₹1.00 (100 paise).')
  }

  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${authHeader}`,
    },
    body: JSON.stringify({
      amount: amountInPaise,
      currency: params.currency || 'INR',
      receipt: params.receipt.slice(0, 40),
      notes: params.notes || {},
    }),
  })

  const data = await response.json()
  if (!response.ok) {
    const errMsg = data?.error?.description || data?.error?.reason || 'Failed to create Razorpay order'
    throw new Error(errMsg)
  }

  return data as RazorpayOrderResponse
}

export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPaymentResponse> {
  const { keyId, keySecret } = getRazorpayCredentials()
  const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64')

  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Basic ${authHeader}`,
    },
  })

  const data = await response.json()
  if (!response.ok) {
    const errMsg = data?.error?.description || 'Failed to verify payment with Razorpay'
    throw new Error(errMsg)
  }

  return data as RazorpayPaymentResponse
}

export function verifyRazorpayCheckoutSignature(params: {
  orderId: string
  paymentId: string
  signature: string
}): boolean {
  const { keySecret } = getRazorpayCredentials()
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest('hex')

  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(params.signature, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function verifyRazorpayWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET
  if (!webhookSecret) return false

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex')

  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(signatureHeader, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}
