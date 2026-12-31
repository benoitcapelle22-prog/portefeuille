import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { emailLinkRefused, openedFromRecoveryLink, supabase } from "../supabase";
import { stopAutoBackup } from "../utils/backup";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

/** N'affiche l'application (et ne charge les données) qu'une fois l'utilisateur connecté. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<"loading" | "signedOut" | "signedIn">("loading");
  const [choosingPassword, setChoosingPassword] = useState(openedFromRecoveryLink);
  const [linkRefused, setLinkRefused] = useState(emailLinkRefused);

  useEffect(() => {
    // Sinon le message « lien refusé » reviendrait à chaque rechargement.
    if (emailLinkRefused) window.history.replaceState(null, "", window.location.pathname);
    // INITIAL_SESSION est émis dès l'abonnement : pas besoin d'appeler getSession().
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) setLinkRefused(false);
      else stopAutoBackup();
      setStatus(session ? "signedIn" : "signedOut");
    });
    return () => data.subscription.unsubscribe();
  }, []);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground">
        Chargement…
      </div>
    );
  }
  if (status === "signedOut") return <LoginForm linkRefused={linkRefused || choosingPassword} />;
  if (choosingPassword) return <NewPasswordForm onDone={() => setChoosingPassword(false)} />;
  return <>{children}</>;
}

const LINK_REFUSED = "Ce lien n'est plus valable. Demandez-en un nouveau avec « Mot de passe oublié ? ».";

function LoginForm({ linkRefused }: { linkRefused: boolean }) {
  const [mode, setMode] = useState<"login" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(linkRefused ? LINK_REFUSED : null);
  const [linkSent, setLinkSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const switchMode = (next: "login" | "forgot") => {
    setMode(next);
    setError(null);
    setLinkSent(false);
  };

  const signIn = async () => {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (!error) return;
    setError(
      error.code === "invalid_credentials"
        ? "Adresse e-mail ou mot de passe incorrect."
        : `Connexion impossible : ${error.message}`
    );
  };

  const sendLink = async () => {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin,
    });
    if (!error) {
      setLinkSent(true);
      return;
    }
    setError(
      error.code === "over_email_send_rate_limit" || error.code === "over_request_rate_limit"
        ? "Trop de demandes. Réessayez dans une heure."
        : `Envoi impossible : ${error.message}`
    );
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setLinkSent(false);
    await (mode === "login" ? signIn() : sendLink());
    setSubmitting(false);
  };

  return (
    <AuthCard onSubmit={onSubmit} title={mode === "login" ? "Portefeuille boursier" : "Mot de passe oublié"}>
      <div className="space-y-2">
        <Label htmlFor="email">Adresse e-mail</Label>
        <Input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      {mode === "login" && (
        <div className="space-y-2">
          <Label htmlFor="password">Mot de passe</Label>
          <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {linkSent && (
        <p role="status" className="text-sm">
          Si un compte existe pour cette adresse, un e-mail vient de partir. Ouvrez le lien qu'il
          contient pour choisir un nouveau mot de passe. Pensez à regarder dans les indésirables.
        </p>
      )}
      <Button type="submit" className="w-full" disabled={submitting}>
        {mode === "login"
          ? submitting ? "Connexion…" : "Se connecter"
          : submitting ? "Envoi…" : "Recevoir un lien par e-mail"}
      </Button>
      <Button type="button" variant="link" className="w-full" disabled={submitting} onClick={() => switchMode(mode === "login" ? "forgot" : "login")}>
        {mode === "login" ? "Mot de passe oublié ?" : "Retour à la connexion"}
      </Button>
    </AuthCard>
  );
}

function NewPasswordForm({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirmation) {
      setError("Les deux mots de passe sont différents.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const { error } = await supabase.auth.updateUser({ password });
    setSubmitting(false);
    if (!error) {
      toast.success("Nouveau mot de passe enregistré.");
      onDone();
      return;
    }
    setError(
      error.code === "same_password"
        ? "Choisissez un mot de passe différent de l'ancien."
        : error.code === "weak_password"
          ? "Ce mot de passe est trop simple. Choisissez-en un plus long."
          : `Enregistrement impossible : ${error.message}`
    );
  };

  return (
    <AuthCard onSubmit={onSubmit} title="Choisir un nouveau mot de passe">
      <div className="space-y-2">
        <Label htmlFor="new-password">Nouveau mot de passe</Label>
        <Input id="new-password" type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} />
        <p className="text-xs text-muted-foreground">12 caractères au minimum.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirm-password">Confirmer le mot de passe</Label>
        <Input id="confirm-password" type="password" autoComplete="new-password" required value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={submitting}>
        {submitting ? "Enregistrement…" : "Enregistrer"}
      </Button>
    </AuthCard>
  );
}

function AuthCard({ title, onSubmit, children }: { title: string; onSubmit: (e: FormEvent) => void; children: ReactNode }) {
  return (
    <main className="min-h-screen flex items-center justify-center bg-background p-4">
      <form onSubmit={onSubmit} className="w-full max-w-sm space-y-4 rounded-lg border bg-card p-6">
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </form>
    </main>
  );
}
