import { NextResponse, type NextRequest } from "next/server";
import { isRequestAuthenticated } from "@/lib/auth";
import {
  getLoginSessionManager,
  type LoginSessionSseMessage,
} from "@/lib/login-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await isRequestAuthenticated(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const encoder = new TextEncoder();
  const manager = getLoginSessionManager();

  let cleanupFn: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let keepAliveTimer: NodeJS.Timeout | null = null;
      let unsubscribe: (() => void) | null = null;

      const teardown = () => {
        if (closed) return;
        closed = true;
        if (keepAliveTimer) {
          clearInterval(keepAliveTimer);
          keepAliveTimer = null;
        }
        if (unsubscribe) {
          const fn = unsubscribe;
          unsubscribe = null;
          fn();
        }
        try {
          controller.close();
        } catch {
          // Stream mungkin sudah ditutup oleh client
        }
      };

      cleanupFn = teardown;

      const sendEvent = (msg: LoginSessionSseMessage) => {
        if (closed) return;
        try {
          const chunk = `event: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`;
          controller.enqueue(encoder.encode(chunk));

          if (msg.event === "connected" || msg.event === "closed") {
            setTimeout(() => {
              teardown();
            }, 50);
          }
        } catch {
          teardown();
        }
      };

      unsubscribe = manager.subscribe(sendEvent);

      keepAliveTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          teardown();
        }
      }, 15_000);

      req.signal.addEventListener("abort", teardown, { once: true });
    },
    cancel() {
      if (cleanupFn) {
        cleanupFn();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
