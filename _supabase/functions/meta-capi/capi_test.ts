// deno test _supabase/functions/meta-capi/  (dados fictícios, sem rede)
import { montarEvento, normCidade, normCookieMeta, normEmail, normFone, normNome, normUF, sha256 } from "./capi.ts";
import { tratar } from "./handler.ts";

function igual(a: unknown, b: unknown, msg = "") {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg}\n  esperado: ${y}\n  recebido: ${x}`);
}
function ok(v: unknown, msg = "") {
  if (!v) throw new Error(msg || "condição falsa");
}

const SITE = "https://www.supersunn.com.br";
const FBP = "fb.1.1765222000000.1234567890";
const FBC = "fb.1.1765222000000.IwAR0testeFbclid";
const leadFicticio = {
  event_id: "6f1c1f6e-3a7b-4a39-9a51-6a8a3b0f2c11",
  event_source_url: SITE + "/?utm_source=meta&fbclid=IwAR0testeFbclid",
  nome: "João  Teste da Silva",
  whatsapp: "(34) 90000-0000",
  email: " Teste.Ficticio@Exemplo.COM ",
  cidade: "Uberlândia",
  uf: "MG",
  value: 14990.4,
  fbp: FBP,
  fbc: FBC,
};

Deno.test("normalização dos dados", () => {
  igual(normFone("(34) 90000-0000"), "5534900000000", "celular com DDD");
  igual(normFone("+55 34 90000-0000"), "5534900000000", "já com +55");
  igual(normFone("(34) 3200-0000"), "553432000000", "fixo");
  igual(normFone("12345"), "", "curto demais");
  igual(normEmail(" Teste.Ficticio@Exemplo.COM "), "teste.ficticio@exemplo.com");
  igual(normEmail("sem-arroba"), "");
  igual(normNome("João  Teste da Silva"), { fn: "joão", ln: "silva" });
  igual(normNome("Maria"), { fn: "maria", ln: "" });
  igual(normCidade("Uberlândia"), "uberlandia");
  igual(normCidade("São João del-Rei"), "saojoaodelrei");
  igual(normUF("MG"), "mg");
  igual(normUF("Minas"), "");
  igual(normCookieMeta(FBP), FBP);
  igual(normCookieMeta("qualquer coisa"), "");
});

Deno.test("sha256 confere com valor conhecido", async () => {
  igual(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

Deno.test("evento Lead com dados em SHA-256 e nada em texto puro", async () => {
  const ev = await montarEvento(leadFicticio, { ip: "200.1.2.3, 10.0.0.1", userAgent: "Mozilla/5.0 Teste", agora: 1_765_222_333_000 });
  igual(ev.event_name, "Lead");
  igual(ev.event_time, 1_765_222_333);
  igual(ev.event_id, leadFicticio.event_id);
  igual(ev.action_source, "website");
  igual(ev.user_data.ph, [await sha256("5534900000000")]);
  igual(ev.user_data.em, [await sha256("teste.ficticio@exemplo.com")]);
  igual(ev.user_data.fn, [await sha256("joão")]);
  igual(ev.user_data.ln, [await sha256("silva")]);
  igual(ev.user_data.ct, [await sha256("uberlandia")]);
  igual(ev.user_data.st, [await sha256("mg")]);
  igual(ev.user_data.country, [await sha256("br")]);
  igual(ev.user_data.external_id, ev.user_data.ph);
  igual(ev.user_data.client_ip_address, "200.1.2.3");
  igual(ev.user_data.fbp, FBP);
  igual(ev.user_data.fbc, FBC);
  igual(ev.custom_data.value, 14990);
  igual(ev.custom_data.currency, "BRL");
  const json = JSON.stringify(ev).toLowerCase();
  for (const claro of ["90000", "exemplo.com", "joão", "silva", "uberl"]) {
    ok(!json.includes(claro), `dado em texto puro no evento: ${claro}`);
  }
});

Deno.test("evento sem event_id ou sem identificação é recusado", async () => {
  let erro = "";
  try { await montarEvento({ ...leadFicticio, event_id: "x" }, {}); } catch (e) { erro = (e as Error).message; }
  ok(erro.includes("event_id"), "deveria recusar event_id inválido");
  erro = "";
  try { await montarEvento({ event_id: leadFicticio.event_id, nome: "Fulano" }, {}); } catch (e) { erro = (e as Error).message; }
  ok(erro.includes("identificar"), "deveria recusar lead sem contato");
});

type Chamada = { url: string; corpo: Record<string, unknown> };
function dependencias(token: string, respostaMeta: { status: number; corpo: unknown }) {
  const chamadas: Chamada[] = [];
  const logs: string[] = [];
  return {
    chamadas,
    logs,
    dep: {
      env: (n: string) => (n === "META_CAPI_TOKEN" ? token : undefined),
      fetch: ((url: string, init: RequestInit) => {
        chamadas.push({ url, corpo: JSON.parse(String(init.body)) });
        return Promise.resolve(new Response(JSON.stringify(respostaMeta.corpo), { status: respostaMeta.status }));
      }) as unknown as typeof fetch,
      log: (l: string) => logs.push(l),
    },
  };
}
const req = (corpo: unknown, origem: string | null, metodo = "POST") =>
  new Request("http://localhost/meta-capi", {
    method: metodo,
    headers: {
      "content-type": "text/plain;charset=UTF-8",
      "user-agent": "Mozilla/5.0 Teste",
      "x-forwarded-for": "200.1.2.3",
      ...(origem ? { origin: origem } : {}),
    },
    body: metodo === "POST" ? (typeof corpo === "string" ? corpo : JSON.stringify(corpo)) : undefined,
  });

Deno.test("CORS e origem", async () => {
  const { dep } = dependencias("tok", { status: 200, corpo: {} });
  const pre = await tratar(req(null, SITE, "OPTIONS"), dep);
  igual(pre.status, 200);
  igual(pre.headers.get("access-control-allow-origin"), SITE);
  igual((await tratar(req(leadFicticio, "https://site-estranho.com"), dep)).status, 403, "outra origem");
  igual((await tratar(req(leadFicticio, null), dep)).status, 403, "sem origem e sem código de teste");
  igual((await tratar(req("{quebrado", SITE), dep)).status, 400, "JSON inválido");
  igual((await tratar(req({ ...leadFicticio, event_id: "" }, SITE), dep)).status, 422, "sem event_id");
});

Deno.test("sem token: não envia e avisa", async () => {
  const { dep, chamadas } = dependencias("", { status: 200, corpo: {} });
  const r = await tratar(req(leadFicticio, SITE), dep);
  igual(r.status, 202);
  igual((await r.json()).enviado, false);
  igual(chamadas.length, 0, "não deveria chamar a Meta");
});

Deno.test("com token: envia para a Meta com o mesmo event_id", async () => {
  const { dep, chamadas, logs } = dependencias("tok-ficticio", {
    status: 200,
    corpo: { events_received: 1, messages: [], fbtrace_id: "Atrace" },
  });
  const r = await tratar(req(leadFicticio, SITE), dep);
  igual(r.status, 200);
  const j = await r.json();
  igual([j.enviado, j.events_received, j.teste], [true, 1, false]);
  igual(chamadas.length, 1);
  igual(chamadas[0].url, "https://graph.facebook.com/v26.0/1032896306494136/events");
  igual(chamadas[0].corpo.access_token, "tok-ficticio");
  igual((chamadas[0].corpo.data as { event_id: string }[])[0].event_id, leadFicticio.event_id);
  ok(!("test_event_code" in chamadas[0].corpo), "evento real não leva código de teste");
  ok(!logs.join(" ").includes("tok-ficticio"), "o token não pode aparecer no log");
});

Deno.test("modo de teste: aceita chamada sem origem e repassa o código", async () => {
  const { dep, chamadas } = dependencias("tok-ficticio", { status: 200, corpo: { events_received: 1 } });
  const r = await tratar(req({ ...leadFicticio, test_event_code: "TEST12345" }, null), dep);
  igual(r.status, 200);
  igual(chamadas[0].corpo.test_event_code, "TEST12345");
});

Deno.test("erro da Meta volta como 502 sem expor o token", async () => {
  const { dep } = dependencias("tok-ficticio", {
    status: 400,
    corpo: { error: { message: "Invalid OAuth access token", code: 190 } },
  });
  const r = await tratar(req(leadFicticio, SITE), dep);
  igual(r.status, 502);
  const j = await r.json();
  igual(j.erro.code, 190);
  ok(!JSON.stringify(j).includes("tok-ficticio"));
});
