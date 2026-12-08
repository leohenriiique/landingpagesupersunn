// Função "meta-capi" (Supabase Edge Function): envia o evento "Lead" do simulador
// para a API de Conversões da Meta pelo servidor.
//
// O navegador manda o mesmo event_id usado no pixel, então a Meta junta os dois
// envios num evento só (deduplicação). Os dados pessoais saem daqui em SHA-256.
//
// Segredo necessário (Supabase → Edge Functions → Secrets):
//   META_CAPI_TOKEN   token gerado no Gerenciador de Eventos (API de Conversões)
// Opcionais: META_PIXEL_ID (padrão 1032896306494136), META_API_VERSION (padrão v26.0)
//
// Teste manual (sem afetar os anúncios): mande "test_event_code" no corpo com o
// código da aba "Testar eventos" do Gerenciador de Eventos.

import { type LeadEntrada, montarEvento } from "./capi.ts";

export const ORIGENS = ["https://www.supersunn.com.br", "https://supersunn.com.br"];

type Dependencias = {
  env: (nome: string) => string | undefined;
  fetch: typeof fetch;
  log: (linha: string) => void;
};

const padrao: Dependencias = {
  env: (nome) => Deno.env.get(nome),
  fetch: (...a) => fetch(...a),
  log: (linha) => console.log(linha),
};

function cabecalhos(origem: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origem && ORIGENS.includes(origem) ? origem : ORIGENS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8",
  };
}

const resposta = (corpo: unknown, status: number, h: Record<string, string>) =>
  new Response(JSON.stringify(corpo), { status, headers: h });

export async function tratar(req: Request, dep: Dependencias = padrao): Promise<Response> {
  const origem = req.headers.get("origin");
  const h = cabecalhos(origem);

  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: h });
  if (req.method !== "POST") return resposta({ ok: false, erro: "use POST" }, 405, h);

  const bruto = await req.text();
  if (bruto.length > 8000) return resposta({ ok: false, erro: "corpo grande demais" }, 413, h);

  let b: LeadEntrada & { test_event_code?: unknown };
  try {
    b = JSON.parse(bruto);
    if (!b || typeof b !== "object") throw new Error();
  } catch {
    return resposta({ ok: false, erro: "JSON inválido" }, 400, h);
  }

  const codigoTeste = typeof b.test_event_code === "string" && /^TEST[A-Za-z0-9]{1,20}$/.test(b.test_event_code)
    ? b.test_event_code
    : "";

  // navegador: só o site da SUPERSUNN; chamada sem Origin (servidor): só em modo de teste
  if (origem ? !ORIGENS.includes(origem) : !codigoTeste) {
    return resposta({ ok: false, erro: "origem não autorizada" }, 403, h);
  }

  let evento;
  try {
    evento = await montarEvento(b, {
      ip: req.headers.get("x-forwarded-for") ?? req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip"),
      userAgent: req.headers.get("user-agent"),
    });
  } catch (e) {
    return resposta({ ok: false, erro: (e as Error).message }, 422, h);
  }

  const token = dep.env("META_CAPI_TOKEN") ?? "";
  if (!token) {
    dep.log(JSON.stringify({ event_id: evento.event_id, enviado: false, motivo: "sem META_CAPI_TOKEN" }));
    return resposta({ ok: true, enviado: false, motivo: "META_CAPI_TOKEN não configurado" }, 202, h);
  }

  const pixel = dep.env("META_PIXEL_ID") || "1032896306494136";
  const versao = dep.env("META_API_VERSION") || "v26.0";
  const corpo: Record<string, unknown> = { data: [evento], access_token: token };
  if (codigoTeste) corpo.test_event_code = codigoTeste;

  try {
    const r = await dep.fetch(`https://graph.facebook.com/${versao}/${pixel}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({})) as {
      events_received?: number;
      fbtrace_id?: string;
      error?: { message?: string; code?: number };
    };
    dep.log(JSON.stringify({
      event_id: evento.event_id,
      teste: !!codigoTeste,
      status: r.status,
      recebidos: j.events_received ?? null,
      erro: j.error?.message ?? null,
    }));
    return resposta({
      ok: r.ok,
      enviado: r.ok,
      teste: !!codigoTeste,
      events_received: j.events_received ?? null,
      fbtrace_id: j.fbtrace_id ?? null,
      erro: j.error ? { code: j.error.code ?? null, message: j.error.message ?? null } : null,
    }, r.ok ? 200 : 502, h);
  } catch (e) {
    dep.log(JSON.stringify({ event_id: evento.event_id, enviado: false, erro: String(e) }));
    return resposta({ ok: false, enviado: false, erro: "falha ao falar com a Meta" }, 502, h);
  }
}
