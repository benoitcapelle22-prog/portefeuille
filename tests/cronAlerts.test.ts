import { afterEach, beforeEach, expect, it, vi } from "vitest";

const env = {
  VITE_SUPABASE_URL: "http://supabase.invalid", SUPABASE_SECRET_KEY: "sb_secret_test",
  CRON_SECRET: "secret", RESEND_API_KEY: "re_test", ALERT_EMAIL_TO: "moi@example.com",
};
let saved: string | null, mails: any[], resendStatus: number;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  saved = null; mails = []; resendStatus = 200;
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "supabase.invalid") {
      const table = url.pathname.split("/").pop();
      if (init.method === "POST") {
        expect(table).toBe("settings"); // seule écriture permise
        saved = JSON.parse(init.body)[0].value;
        return new Response(null, { status: 201 });
      }
      return json({
        portfolios: [{ id: "p1", name: "PEA", currency: "EUR" }],
        positions: [{ portfolio_id: "p1", code: "mc.pa ", name: "LVMH", stop_loss: 100, currency: "EUR", manual_current_price: null }],
        swing_plans: [], lt_plans: [],
        settings: saved ? [{ value: saved }] : [],
      }[table!]);
    }
    if (url.hostname === "api.resend.com") { mails.push(JSON.parse(init.body)); return json({}, resendStatus); }
    if (url.hostname === "api.frankfurter.dev") return json({ rates: { USD: 1.2 } });
    if (url.pathname.includes("/chart/")) {
      expect(url.pathname).toContain("MC.PA");
      return json({ chart: { result: [{ meta: { regularMarketPrice: 95, regularMarketDayLow: 94, regularMarketDayHigh: 101, currency: "EUR" } }] } });
    }
    if (url.pathname.includes("/quoteSummary/")) return json({}, 404);
    return new Response("crumb", { headers: { "set-cookie": "a=b; path=/" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function call(authorization = "Bearer secret") {
  const { default: handler } = await import("../api/cron-alerts");
  const out: any = {};
  await handler({ headers: { authorization } }, { status(c) { out.status = c; return this; }, json(b) { out.body = b; } });
  return out;
}

it("refuse un appel sans le secret", async () => {
  expect((await call("Bearer autre")).status).toBe(401);
  expect(mails).toHaveLength(0);
});

it("envoie une fois, puis se tait tant que rien ne change", async () => {
  expect(await call()).toMatchObject({ status: 200, body: { sent: true, withoutQuote: 0 } });
  expect(mails[0]).toMatchObject({ to: ["moi@example.com"], subject: "Portefeuille : 1 alerte" });
  expect((await call()).body.sent).toBe(false);
  expect(mails).toHaveLength(1);
});

it("n'enregistre rien si l'envoi échoue, pour renvoyer le lendemain", async () => {
  resendStatus = 403;
  expect((await call()).status).toBe(500);
  expect(saved).toBeNull();
});

it("nomme les variables manquantes", async () => {
  vi.stubEnv("RESEND_API_KEY", "");
  expect((await call()).body.error).toContain("RESEND_API_KEY");
});
