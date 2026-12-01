import { createClient } from '@/utils/supabase/server'
import { redirect } from 'next/navigation'
import InvoicesClient from './InvoicesClient'
import { isRazorpayConfigured } from '@/lib/razorpay'
import { getTodayISTDateString, type InvoiceRecord } from '@/lib/invoices'

export const dynamic = 'force-dynamic'

export default async function InvoicesPage() {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect('/login')
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, full_name')
    .eq('id', user.id)
    .single()

  const isAdmin = profile?.role?.toLowerCase()?.trim() === 'admin'
  if (!isAdmin) {
    redirect('/dashboard')
  }

  // Fetch all CRM team members for Payment Owner dropdown
  const { data: users } = await supabase
    .from('profiles')
    .select('id, email, full_name, role')
    .order('created_at', { ascending: false })

  // Fetch pipelines & stages (in case a new client is added as a CRM lead during invoice creation)
  const { data: pipelines } = await supabase
    .from('pipelines')
    .select('id, name')
    .order('created_at', { ascending: true })

  const { data: stages } = await supabase
    .from('pipeline_stages')
    .select('id, pipeline_id, name, order_index')
    .order('order_index', { ascending: true })

  // Fetch invoices scoped by role (admins see all, employees see assigned or created)
  let invoicesQuery = supabase
    .from('invoices')
    .select('*, invoice_payments(*)')
    .order('created_at', { ascending: false })

  if (!isAdmin) {
    invoicesQuery = invoicesQuery.or(`assigned_to.eq.${user.id},created_by.eq.${user.id}`)
  }

  const { data: invoicesData, error: invoicesError } = await invoicesQuery

  const schemaMissing =
    Boolean(invoicesError) &&
    (invoicesError?.code === '42P01' ||
      invoicesError?.code === 'PGRST205' ||
      invoicesError?.message?.toLowerCase().includes('invoices'))

  // Sort payments inside each invoice chronologically
  const normalizedInvoices: InvoiceRecord[] = (invoicesData || []).map((inv) => ({
    ...(inv as InvoiceRecord),
    invoice_payments: [...(inv.invoice_payments || [])].sort(
      (a, b) => new Date(a.paid_at).getTime() - new Date(b.paid_at).getTime()
    ),
  }))

  return (
    <InvoicesClient
      initialInvoices={normalizedInvoices}
      users={users || []}
      pipelines={pipelines || []}
      stages={stages || []}
      isAdmin={isAdmin}
      currentUserId={user.id}
      razorpayConfigured={isRazorpayConfigured()}
      schemaMissing={schemaMissing}
      schemaErrorMessage={invoicesError?.message}
      todayDateStr={getTodayISTDateString()}
    />
  )
}
