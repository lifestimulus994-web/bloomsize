import { verify } from "../../../../lib/flitt";
import { fulfil, fulfilmentReady } from "../../../../lib/fulfil";

// Server-to-server notification from Flitt. It is the only place where a
// payment counts as paid — the browser redirect that follows can be faked.
export async function POST(req) {
  const secret = process.env.FLITT_SECRET_KEY;
  if (!secret) return new Response(null, { status: 503 });

  const body = await req.json().catch(() => null);
  if (!body || !verify(secret, body)) {
    console.warn("[flitt] callback with a bad signature rejected");
    return new Response(null, { status: 403 });
  }

  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  const meta = parse(body.merchant_data) || {};

  if (body.order_status === "approved") {
    const isTest = body.additional_info?.includes('"is_test": true') ?? false;
    if (fulfilmentReady()) {
      try {
        await fulfil({
          orderId: body.order_id,
          paymentId: body.payment_id,
          email: body.sender_email,
          planId: meta.planId,
          programId: meta.programId,
          amount: body.amount,
          currency: body.currency,
          isTest,
        });
      } catch (e) {
        // Non-200 makes Flitt call again later; the orders table stops a
        // second email once one has gone out.
        console.error("[flitt] fulfilment failed:", body.order_id, e.message);
        return new Response(null, { status: 500 });
      }
    } else {
      console.error("[flitt] paid but RESEND_API_KEY / SUPABASE_SERVICE_ROLE_KEY missing — nothing emailed");
    }
    console.log("[flitt] paid", JSON.stringify({
      order: body.order_id,
      payment: body.payment_id,
      amount: body.amount,
      currency: body.currency,
      email: body.sender_email,
      plan: meta.planId,
      program: meta.programId,
      rectoken: body.rectoken || null,
      test: isTest,
    }));
  } else {
    console.log("[flitt] order", body.order_id, "status", body.order_status);
  }

  // Only a 200 stops Flitt from retrying.
  return new Response(null, { status: 200 });
}
