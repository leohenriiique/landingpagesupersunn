// Entrada da Edge Function "meta-capi" (Supabase). Publicada com verify_jwt = false:
// o site chama sem login, e a própria função só aceita o domínio da SUPERSUNN.
import { tratar } from "./handler.ts";

Deno.serve((req) => tratar(req));
