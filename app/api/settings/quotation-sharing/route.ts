import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth';
import { ENV } from '@/lib/env';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await requireSession(req);
  if (!session) return NextResponse.json({ success: false, message: 'Session expired.' }, { status: 401 });

  return NextResponse.json({
    success: true,
    email: {
      resendApiKey: Boolean(ENV.RESEND_API_KEY),
      senderEmail: Boolean(ENV.QUOTATION_FROM_EMAIL),
      ready: Boolean(ENV.RESEND_API_KEY && ENV.QUOTATION_FROM_EMAIL)
    },
    whatsapp: {
      accessToken: Boolean(ENV.WHATSAPP_ACCESS_TOKEN),
      phoneNumberId: Boolean(ENV.WHATSAPP_PHONE_NUMBER_ID),
      graphVersion: Boolean(ENV.WHATSAPP_GRAPH_VERSION),
      ready: Boolean(ENV.WHATSAPP_ACCESS_TOKEN && ENV.WHATSAPP_PHONE_NUMBER_ID && ENV.WHATSAPP_GRAPH_VERSION)
    }
  }, { headers: { 'Cache-Control': 'no-store' } });
}
