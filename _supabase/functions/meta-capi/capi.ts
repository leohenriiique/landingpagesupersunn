// Regras da API de Conversões da Meta para o evento "Lead" do simulador.
// Funções puras (sem rede): normalizam os dados do formulário, aplicam SHA-256
// e montam o evento no formato que a Meta espera.
// Referência: https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters

export type LeadEntrada = {
  event_id?: unknown;
  event_source_url?: unknown;
  nome?: unknown;
  whatsapp?: unknown;
  email?: unknown;
  cidade?: unknown;
  uf?: unknown;
  value?: unknown;
  fbp?: unknown;
  fbc?: unknown;
};

export type Requisicao = { ip?: string | null; userAgent?: string | null; agora?: number };

const texto = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");

export async function sha256(valor: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(valor));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** e-mail em minúsculas, sem espaços */
export function normEmail(v: unknown): string {
  const e = texto(v).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : "";
}

/** telefone só com dígitos, com o código do país (55) — ex.: (34) 99948-5920 → 5534999485920 */
export function normFone(v: unknown): string {
  let d = texto(v).replace(/\D/g, "").replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) d = "55" + d; // DDD + número
  return /^55\d{10,11}$/.test(d) ? d : "";
}

/** primeiro e último nome em minúsculas, sem pontuação (acentos mantidos em UTF-8, como a Meta pede) */
export function normNome(v: unknown): { fn: string; ln: string } {
  const partes = texto(v).toLowerCase().normalize("NFC")
    .replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  return { fn: partes[0] ?? "", ln: partes.length > 1 ? partes[partes.length - 1] : "" };
}

/** cidade em minúsculas, sem acento e sem espaço — ex.: "Uberlândia" → "uberlandia" */
export function normCidade(v: unknown): string {
  return semAcento(texto(v).toLowerCase()).replace(/[^a-z]/g, "");
}

/** UF com 2 letras minúsculas — ex.: "MG" → "mg" */
export function normUF(v: unknown): string {
  const u = texto(v, 10).toLowerCase().replace(/[^a-z]/g, "");
  return u.length === 2 ? u : "";
}

/** cookies do pixel: _fbp = fb.1.<ms>.<número>, _fbc = fb.1.<ms>.<fbclid> */
export function normCookieMeta(v: unknown): string {
  const c = texto(v, 500).trim();
  return /^fb\.\d\.\d{10,14}\.[A-Za-z0-9_.\-]+$/.test(c) ? c : "";
}

export function eventIdValido(v: unknown): string {
  const id = texto(v, 80);
  return /^[A-Za-z0-9_\-]{8,64}$/.test(id) ? id : "";
}

export function primeiroIp(cabecalho: string | null | undefined): string {
  const ip = (cabecalho ?? "").split(",")[0].trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : "";
}

/** monta o evento "Lead" com os dados pessoais em SHA-256 */
export async function montarEvento(b: LeadEntrada, req: Requisicao) {
  const event_id = eventIdValido(b.event_id);
  if (!event_id) throw new Error("event_id ausente ou inválido");

  const em = normEmail(b.email);
  const ph = normFone(b.whatsapp);
  const { fn, ln } = normNome(b.nome);
  const ct = normCidade(b.cidade);
  const st = normUF(b.uf);
  const fbp = normCookieMeta(b.fbp);
  const fbc = normCookieMeta(b.fbc);
  if (!em && !ph && !fbp && !fbc) throw new Error("sem dados para identificar o lead");

  const h = async (v: string) => (v ? [await sha256(v)] : undefined);
  const valor = Number(b.value);
  const url = texto(b.event_source_url, 500);

  return {
    event_name: "Lead",
    event_time: Math.floor((req.agora ?? Date.now()) / 1000),
    event_id,
    action_source: "website",
    event_source_url: /^https?:\/\//.test(url) ? url : undefined,
    user_data: {
      em: await h(em),
      ph: await h(ph),
      fn: await h(fn),
      ln: await h(ln),
      ct: await h(ct),
      st: await h(st),
      country: await h("br"),
      external_id: await h(ph),
      client_ip_address: primeiroIp(req.ip) || undefined,
      client_user_agent: texto(req.userAgent, 500) || undefined,
      fbp: fbp || undefined,
      fbc: fbc || undefined,
    },
    custom_data: {
      currency: "BRL",
      value: Number.isFinite(valor) && valor > 0 && valor < 10_000_000 ? Math.round(valor) : undefined,
      content_name: "Simulador de economia",
    },
  };
}
