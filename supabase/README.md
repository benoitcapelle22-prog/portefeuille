# Accès aux données

L'application est prévue pour un seul utilisateur. L'adresse Supabase et la clé
publique sont visibles dans le site : c'est normal, mais la protection doit donc
venir de la connexion et des règles d'accès (RLS), jamais de ces valeurs.

| Accès | Identité | Droits |
|---|---|---|
| Visiteur sans connexion | clé publique (`anon`) | aucun |
| Application | propriétaire connecté | lecture et écriture |
| `api/cron-prices.ts`, `api/cron-alerts.ts` | clé secrète, côté serveur uniquement | contourne la RLS |

Tables : `portfolios`, `transactions`, `positions`, `closed_positions`,
`settings`, `swing_plans`, `lt_plans`, `daily_prices`.

## Mise en place, dans cet ordre

1. **Contrôler.** Exécuter `01_controle_acces.sql` dans SQL Editor et garder le résultat.
2. **Préparer Supabase.**
   - Dans Authentication, réglages de connexion : désactiver « Allow new users to
     sign up » et vérifier que « Allow anonymous sign-ins » est désactivé.
   - Authentication > Users : créer l'utilisateur, avec confirmation automatique
     de l'adresse et un mot de passe long et unique.
   - Exécuter `02_autoriser_proprietaire.sql`.
   - Settings > API Keys : créer une clé secrète (`sb_secret_…`).
3. **Préparer Vercel, puis publier.** Ajouter les variables de production
   ci-dessous, fusionner la pull request, puis se connecter sur le site et
   vérifier que les portefeuilles s'affichent.
   - `SUPABASE_SECRET_KEY` : la clé secrète. Ne jamais la préfixer par `VITE_`,
     ce qui la publierait dans le site.
   - `CRON_SECRET` : une longue valeur aléatoire.
   - Si un service externe appelle `/api/cron-prices`, y ajouter l'en-tête
     `Authorization: Bearer <CRON_SECRET>`. Sans lui, l'appel est refusé.
4. **Fermer.** Exécuter `03_fermer_acces_public.sql`, puis relancer
   `01_controle_acces.sql` : les huit tables doivent afficher « FERMÉ aux visiteurs ».

Avant l'étape 4, les données restent accessibles comme aujourd'hui.

## Mise à jour v4.31 : dividendes étrangers

Exécuter `04_retenue_dividendes.sql` dans SQL Editor, d'abord sur PTF-dev, puis sur la base
réelle au moment de publier. Le script ajoute deux colonnes vides à `transactions`. Tant qu'il
n'est pas exécuté, l'application fonctionne, mais le pays et la retenue étrangère d'un dividende
ne sont pas proposés à la saisie.

## Mise à jour v4.35 : e-mail d'alertes

Vercel appelle `/api/cron-alerts` du lundi au vendredi entre 21 h et 22 h UTC (22 h à 23 h à
Paris en hiver, 23 h à minuit en été). Un e-mail part au premier passage, puis seulement s'il y a
du nouveau. Aucun script SQL : l'état est gardé dans `settings`, clé `emailAlertsState`.

Variables Vercel, pour l'environnement Production uniquement, suivies d'un redéploiement :

- `SUPABASE_SECRET_KEY` et `CRON_SECRET` : voir plus haut. Vercel envoie lui-même `CRON_SECRET`.
- `RESEND_API_KEY` : clé d'un compte gratuit [Resend](https://resend.com), droit « Sending access ».
- `ALERT_EMAIL_TO` : l'adresse du compte Resend. Sans domaine vérifié, Resend refuse toute autre adresse.

Pour essayer : Vercel > Settings > Cron Jobs > Run. En cas d'échec, View Logs en donne la raison.

## En cas de problème

- **Mot de passe perdu** : cliquer sur « Mot de passe oublié ? » sur la page de
  connexion. L'adresse du site doit figurer dans Authentication > URL Configuration.
  Si l'e-mail n'arrive pas : supprimer puis recréer l'utilisateur dans Supabase, et
  relancer `02_autoriser_proprietaire.sql`. Les données ne sont pas liées à l'utilisateur.
- **Données invisibles après l'étape 4** : relancer `02_autoriser_proprietaire.sql`,
  puis se déconnecter et se reconnecter.
- **Revenir à l'ancienne version du site** : elle n'a pas de connexion et ne
  fonctionnera plus après l'étape 4.
