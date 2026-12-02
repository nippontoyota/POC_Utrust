import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { parseBrokerBidAmount, evaluateBrokerBid } from "@/lib/panelBrokers";
import {
  sendDoubleTickTextMessage,
  claimBrokerChatForAgent,
  ALLOWED_PANEL_BROKER_TEST_MOBILES,
} from "@/lib/doubletick.server";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    console.log("DoubleTick Webhook received:", JSON.stringify(body));

    // Ignore delivery status events (SENT, DELIVERED, READ) to prevent echo loops
    const eventType = String(body.event || body.type || "").toUpperCase();
    if (
      eventType.includes("STATUS") ||
      eventType.includes("DELIVERED") ||
      eventType.includes("SENT") ||
      eventType.includes("READ") ||
      eventType.includes("FAILED")
    ) {
      return NextResponse.json({ ok: true, ignored: `Delivery event ${eventType}` });
    }

    // Helper to safely extract phone string from various formats (string or object with phone/mobile)
    const extractPhone = (val: unknown): string => {
      if (!val) return "";
      if (typeof val === "string" || typeof val === "number") return String(val);
      if (typeof val === "object" && val !== null) {
        const obj = val as Record<string, unknown>;
        return String(obj.phone || obj.mobile || obj.phoneNumber || obj.from || "");
      }
      return "";
    };

    // Extract sender phone from DoubleTick payload (supports sender.phone, chatId, customer.phone, etc.)
    const rawFrom =
      extractPhone(body.payload?.sender) ||
      extractPhone(body.payload?.customer) ||
      extractPhone(body.data?.sender) ||
      extractPhone(body.data?.customer) ||
      extractPhone(body.sender) ||
      extractPhone(body.customer) ||
      extractPhone(body.from) ||
      extractPhone(body.data?.from) ||
      extractPhone(body.payload?.chatId) ||
      extractPhone(body.message?.from) ||
      "";

    // Extract text from DoubleTick payload (handling string, { body: ... }, and nested text)
    let rawText = "";
    const msgObj = body.payload?.message || body.data?.message || body.message;
    if (typeof msgObj?.text === "string") {
      rawText = msgObj.text;
    } else if (msgObj?.text?.body && typeof msgObj.text.body === "string") {
      rawText = msgObj.text.body;
    } else if (typeof msgObj?.body === "string") {
      rawText = msgObj.body;
    } else if (typeof body.payload?.text === "string") {
      rawText = body.payload.text;
    } else if (body.payload?.text?.body && typeof body.payload.text.body === "string") {
      rawText = body.payload.text.body;
    } else if (typeof body.data?.text === "string") {
      rawText = body.data.text;
    } else if (body.data?.text?.body && typeof body.data.text.body === "string") {
      rawText = body.data.text.body;
    } else if (typeof body.text === "string") {
      rawText = body.text;
    } else if (typeof body.message?.text === "string") {
      rawText = body.message.text;
    } else if (body.message?.text?.body && typeof body.message.text.body === "string") {
      rawText = body.message.text.body;
    } else if (typeof body.content?.text === "string") {
      rawText = body.content.text;
    } else if (typeof body.message === "string") {
      rawText = body.message;
    }

    const cleanMobile = String(rawFrom).replace(/\D/g, "").slice(-10);

    if (!cleanMobile || cleanMobile.length !== 10) {
      return NextResponse.json(
        { error: "Could not identify 10-digit sender mobile", received: rawFrom },
        { status: 400 }
      );
    }

    // STRICTEST HARD STOP: If the incoming message is NOT from one of our 3 test numbers,
    // EXIT IMMEDIATELY. Do not query database, do not tag, do not assign, do not reply.
    if (!ALLOWED_PANEL_BROKER_TEST_MOBILES.has(cleanMobile)) {
      return NextResponse.json({ ok: true, status: "ignored_non_whitelisted_number" });
    }

    if (!rawText.trim()) {
      return NextResponse.json({ ok: true, status: "ignored_empty_message" });
    }

    const service = createServiceClient();

    // STRICT GUARD: Verify sender is an active registered panel broker in our database.
    // If the sender is NOT a registered panel broker (e.g. regular Nippon Toyota retail customer),
    // immediately exit. Do NOT tag, do NOT assign, and do NOT reply under any circumstance!
    const { data: broker } = await service
      .from("panel_brokers")
      .select("id, name, mobile, place, is_active")
      .eq("mobile", cleanMobile)
      .eq("is_active", true)
      .maybeSingle();

    if (!broker) {
      console.log(`DoubleTick Webhook: Ignored incoming message from non-broker customer (${cleanMobile})`);
      return NextResponse.json({ ok: true, status: "ignored_non_broker_customer" });
    }

    const brokerName = broker.name;

    // Ensure verified broker contact is tagged and assigned to agent in DoubleTick
    claimBrokerChatForAgent({
      brokerMobile: cleanMobile,
      brokerName,
    }).catch(() => {});

    // Find the relevant broadcasted case. With every broker seeing every
    // branch's vehicles, more than one can be open at once, so a bare-number
    // reply ("750000") is genuinely ambiguous unless we narrow it down:
    //   1. An explicit case-ref fragment in the text (e.g. "0024") always wins.
    //   2. Otherwise, exclude vehicles this broker already quoted -- only one
    //      quote is accepted per vehicle, so those can't be what they mean.
    //   3. If exactly one open, not-yet-quoted vehicle remains, use it.
    //   4. If more than one remains, don't guess -- ask them to resend with
    //      the code, rather than silently attaching the quote to the wrong car.
    const { data: openCases } = await service
      .from("cases")
      .select(`
        id,
        case_ref,
        make,
        model,
        variant,
        registration_year,
        broker_broadcast_at,
        status
      `)
      .not("broker_broadcast_at", "is", null)
      .neq("status", "broker_deal_closed")
      .neq("status", "withdrawn")
      .order("broker_broadcast_at", { ascending: false })
      .limit(20);

    if (!openCases || openCases.length === 0) {
      return NextResponse.json({
        ok: true,
        status: "no_active_case",
        message: "No open broadcasted cases found to attach bid to.",
      });
    }

    const vehicleTitleFor = (c: (typeof openCases)[number]) =>
      [c.registration_year, c.make, c.model, c.variant].filter(Boolean).join(" ") || "Trade-in Vehicle";
    const codeFor = (c: (typeof openCases)[number]) => c.case_ref?.split("-").pop() ?? null;

    let targetCase: (typeof openCases)[number] | null = null;
    let matchedCode: string | null = null;

    // 1. Explicit case-ref fragment mentioned -- always wins, regardless of
    //    whether they've already quoted it (lets them re-confirm by name).
    for (const c of openCases) {
      const code = codeFor(c);
      if (code && rawText.includes(code)) {
        targetCase = c;
        matchedCode = code;
        break;
      }
    }

    if (!targetCase) {
      // 2. Narrow out vehicles this broker already quoted.
      const { data: brokerBids } = await service
        .from("panel_broker_bids")
        .select("case_id")
        .eq("broker_mobile", cleanMobile)
        .in("case_id", openCases.map((c) => c.id));

      const alreadyQuotedIds = new Set((brokerBids ?? []).map((b) => b.case_id));
      const candidates = openCases.filter((c) => !alreadyQuotedIds.has(c.id));

      if (candidates.length === 0) {
        const thankYouText = "Thank you -- you've already submitted quotes for every vehicle currently open. We'll reach out if there's a new one for you.";
        await sendDoubleTickTextMessage({ toMobile: cleanMobile, messageText: thankYouText });
        return NextResponse.json({ ok: true, status: "no_new_case_to_quote" });
      }

      if (candidates.length === 1) {
        // 3. Exactly one genuine candidate -- safe to attribute.
        targetCase = candidates[0];
      } else {
        // 4. Genuinely ambiguous -- ask instead of guessing wrong.
        const list = candidates
          .map((c) => `${vehicleTitleFor(c)} (Code ${codeFor(c) ?? "N/A"})`)
          .join("\n");
        const clarifyText = `You have ${candidates.length} open vehicles to quote on:\n${list}\n\nPlease resend your quote mentioning the code, e.g. "Code ${codeFor(candidates[0]) ?? ""}: 750000".`;

        await sendDoubleTickTextMessage({ toMobile: cleanMobile, messageText: clarifyText });

        return NextResponse.json({
          ok: true,
          status: "ambiguous_multiple_open_cases",
          candidateCount: candidates.length,
        });
      }
    }

    const vehicleTitle = vehicleTitleFor(targetCase);

    // Strip a leading "Code 0002:" style prefix before parsing the amount --
    // otherwise the amount parser can grab the code's own digits (e.g. "0002")
    // instead of the real quote that follows.
    const bidText = matchedCode
      ? rawText.replace(new RegExp(`code\\s*${matchedCode}\\s*[:\\-]?\\s*`, "i"), "")
      : rawText;

    const bidResult = evaluateBrokerBid(bidText);

    // If broker entered a number below ₹10,000, send threshold guidance
    if (bidResult.status === "too_low") {
      const formattedAttempted = `₹${bidResult.amount.toLocaleString("en-IN")}`;
      console.log(`DoubleTick Webhook: Broker ${cleanMobile} entered low bid: ${bidResult.amount}`);

      const tooLowText = `The quote of ${formattedAttempted} is below the minimum vehicle purchase price threshold.\n\nPlease reply with a valid purchase quote of at least ₹10,000 (e.g., 65,000 or 3.5L) for the ${vehicleTitle}.`;

      await sendDoubleTickTextMessage({
        toMobile: cleanMobile,
        messageText: tooLowText,
      });

      return NextResponse.json({
        ok: true,
        status: "bid_below_minimum_threshold",
        attemptedAmount: bidResult.amount,
      });
    }

    // If broker entered non-numeric words (e.g. "hehe", "hello"), send helpful quote guidance
    if (bidResult.status === "not_numeric") {
      console.log(`DoubleTick Webhook: Broker ${cleanMobile} entered non-numeric text: "${rawText}"`);

      const guidanceText = `Greetings from Nippon Toyota UTrust.\n\nTo submit your purchase quote for the ${vehicleTitle}, please reply directly with your offer amount (e.g., 65,000 or 3.5L).`;

      await sendDoubleTickTextMessage({
        toMobile: cleanMobile,
        messageText: guidanceText,
      });

      return NextResponse.json({
        ok: true,
        status: "prompted_numeric_quote",
      });
    }

    const bidAmount = bidResult.amount;

    // Check if broker previously submitted a bid for this case
    const { data: existingBid } = await service
      .from("panel_broker_bids")
      .select("id, bid_amount")
      .eq("case_id", targetCase.id)
      .eq("broker_mobile", cleanMobile)
      .maybeSingle();

    // Enforce strict one-quote policy: each broker may submit only ONE quote per vehicle
    if (existingBid) {
      const formattedExisting = `₹${Number(existingBid.bid_amount).toLocaleString("en-IN")}`;
      console.log(
        `DoubleTick Webhook: Broker ${brokerName} (${cleanMobile}) attempted secondary bid ₹${bidAmount} on case ${targetCase.case_ref || targetCase.id}. Initial bid ${formattedExisting} is locked.`
      );

      const alreadyRecordedText = `Thank you. Your quote of ${formattedExisting} for the ${vehicleTitle} has already been recorded.\n\nOnly one quote is accepted per vehicle. Our team will contact you if your offer is selected.`;

      await sendDoubleTickTextMessage({
        toMobile: cleanMobile,
        messageText: alreadyRecordedText,
      });

      return NextResponse.json({
        ok: true,
        status: "quote_already_recorded",
        message: "Only one quote is accepted per vehicle. Initial quote preserved.",
        existingAmount: existingBid.bid_amount,
        attemptedAmount: bidAmount,
      });
    }

    // Call the database function to record the one-time bid
    const { data: result, error: rpcError } = await service.rpc("record_panel_broker_bid", {
      p_case_id: targetCase.id,
      p_mobile: cleanMobile,
      p_bid_amount: bidAmount,
      p_raw_text: rawText,
    });

    if (rpcError) {
      console.error("Error saving panel broker bid:", rpcError);
      return NextResponse.json({ error: rpcError.message }, { status: 500 });
    }

    console.log(
      `DoubleTick Webhook: Saved initial bid ₹${bidAmount.toLocaleString("en-IN")} from ${brokerName} (${cleanMobile}) on case ${targetCase.case_ref || targetCase.id}`
    );

    // Send instantaneous WhatsApp thank you acknowledgment
    const formattedAmount = `₹${bidAmount.toLocaleString("en-IN")}`;
    const thankYouText = `Thank you! We have received and recorded your quote of ${formattedAmount} for the ${vehicleTitle}.\n\nOur team will contact you if your offer is selected.`;

    await sendDoubleTickTextMessage({
      toMobile: cleanMobile,
      messageText: thankYouText,
    });

    return NextResponse.json({
      success: true,
      bidAmount,
      brokerName,
      caseId: targetCase.id,
      caseRef: targetCase.case_ref,
      acknowledgedViaWhatsApp: true,
    });
  } catch (err: unknown) {
    console.error("DoubleTick webhook error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal webhook error" },
      { status: 500 }
    );
  }
}

// GET handler for DoubleTick webhook verification / health checks
export async function GET() {
  return NextResponse.json({ status: "DoubleTick webhook endpoint active" });
}
