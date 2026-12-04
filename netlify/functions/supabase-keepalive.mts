// Netlify Scheduled Function : maintient le projet Supabase actif.
// Le plan gratuit Supabase met un projet en pause après ~7 jours sans activité
// (le sous-domaine *.supabase.co disparaît alors du DNS et tout le backend tombe).
// Une requête quotidienne légère vers Postgres suffit à l'éviter.
//
// On utilise la clé publishable : la table site_visits a la RLS activée sans policy,
// la requête renvoie donc [] mais s'exécute bien sur la base. Aucune donnée exposée.

export default async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    console.error("[supabase-keepalive] Variables NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY manquantes");
    return new Response("missing env", { status: 500 });
  }

  try {
    const res = await fetch(`${url}/rest/v1/site_visits?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error(`[supabase-keepalive] Échec : HTTP ${res.status} ${await res.text()}`);
      return new Response("ping failed", { status: 502 });
    }
    console.log(`[supabase-keepalive] OK (HTTP ${res.status})`);
    return new Response("ok");
  } catch (err) {
    console.error("[supabase-keepalive] Supabase injoignable :", err);
    return new Response("unreachable", { status: 502 });
  }
};

export const config = {
  schedule: "@daily",
};
